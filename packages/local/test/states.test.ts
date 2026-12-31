import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { AdapterDeclarations } from "../src/local/adapter-declarations.ts";
import type { Conn, RequestContext } from "../src/local/connections.ts";
import { Signals } from "../src/local/signals.ts";
import {
  BLOCKED_AFTER_PUSH_MS,
  IDLE_SETTLE_MS,
  type SeatState,
  States,
  waitingOf,
} from "../src/local/states.ts";
import type { Store } from "../src/local/store/store.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { assertNotRoot, testDeclaration, until } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

// The states of seats (4.7) from seat.report (4.14 "状态上报"), synthesized as 4.11 says, and
// what follows: turn boundaries for pushed deliveries, unconfirmed ones when the adapter goes,
// take that expires, push turned off for a seat that skips confirmation.

const raw = (store: Store) => (store as unknown as { db: DatabaseSync }).db;
const CC: Capabilities = { push: ["now", "turn"], take: ["passive"], confirms: false };

/** A world with a seat `dev` whose instance is a Claude Code session, and a States on its store. */
async function setup(
  t: TestContext,
  options: {
    declared?: string | null;
    launched?: boolean;
    /** Its host takes each batch in a process of its own (4.14 `instances`). */
    perBatch?: boolean;
    signals?: Signals;
    accountRefOf?: (host: string, env: Record<string, string>) => string | null;
  } = {},
) {
  const w = await world(t);
  const instance = w.store.identities.newInstance("default", "dev", "operator", CC, {
    host: "claude-code",
    sessionId: "s1",
    hostPid: null,
    hostStart: null,
  });
  w.store.identities.setHost(instance.seq, { hostEnv: {} });
  if (options.launched === true) {
    // As the launcher's launch, bound to this instance once it started, leaves it.
    raw(w.store)
      .prepare(
        `INSERT INTO launches (id, line, seat, credential_id, state, instance_seq, created)
         VALUES ('l1', 'default', 'dev', 'c1', 'started', ?, '2026-01-01T00:00:00.000Z')`,
      )
      .run(instance.seq);
  }
  let clock = 1_000_000;
  const online = { now: true };
  const declarations = new AdapterDeclarations();
  declarations.record(
    testDeclaration("claude-code", {
      permission_modes: ["auto", "bypassPermissions"],
      skip_permission_modes: ["bypassPermissions"],
      ...(options.perBatch === true ? { instances: "per_batch" as const } : {}),
    }),
  );
  /** On the same store: the first, and one as after the local process started again. */
  const anew = () => {
    const made = new States({
      store: w.store,
      declarations,
      declaredPermissionMode: () => options.declared ?? null,
      now: () => clock,
      online: () => online.now,
      ...(options.signals === undefined ? {} : { signals: options.signals }),
      ...(options.accountRefOf === undefined ? {} : { accountRefOf: options.accountRefOf }),
    });
    t.after(() => made.stop());
    return made;
  };
  const states = anew();
  const handler = states.handlers()[0]?.[1] as (ctx: RequestContext) => unknown;
  const adapter: Caller = { kind: "adapter", host: "claude-code" };
  const own: Caller = { kind: "seat", line: "default", name: "dev", instance: instance.instance };
  const report = (caller: Caller, frame: Record<string, unknown>) =>
    handler({ conn: {} as Conn, caller, request: { id: "r", op: "seat.report", frame } });
  let seq = 1_000;
  const fromAdapter = (
    hostStatus: string,
    extra: Record<string, unknown> = {},
    params: Record<string, unknown> = {},
  ) =>
    report(adapter, {
      seq: ++seq,
      line: "default",
      seat: "dev",
      instance: instance.instance,
      observed: { host_status: hostStatus, ...extra },
      ...params,
    });
  const fromHook = (observed: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    report(own, { seq: ++seq, observed, ...extra });
  const state = () => states.view("default", "dev")?.state as SeatState;
  const advance = (ms: number) => {
    clock += ms;
  };
  return {
    ...{ w, states, instance, report, fromAdapter, fromHook, state, adapter, own, advance },
    ...{ online, anew },
  };
}

/** A delivery to dev handed over on the push path, as the push path will record it. */
async function pushed(
  w: Awaited<ReturnType<typeof world>>,
  options: { busy: boolean; mode: string },
): Promise<string> {
  const orch = await w.seat("orch");
  const id = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }))[
    "id"
  ] as string;
  raw(w.store)
    .prepare(
      `UPDATE deliveries SET stage = 'handed', mode_used = ?, awaits_ack = 0, turn_seen = 0,
         handed_at = ?, handed_busy = ? WHERE message_id = ?`,
    )
    .run(options.mode, new Date().toISOString(), options.busy ? 1 : 0, id);
  return id;
}

const degraded = (w: Awaited<ReturnType<typeof world>>) =>
  w.store
    .events()
    .filter((e) => e.type === "degraded")
    .map((e) => e.reason);

const finished = (w: Awaited<ReturnType<typeof world>>, id: string) =>
  w.store.messaging.delivery(id, "dev")?.turnSeen === true;

describe("seat.report (4.14)", () => {
  // Fails if what an adapter notes of its host is lost, stays once it is over, or one of no known
  // word is shown or refuses the report; if the batches in a row are counted wrong; or a seat's own
  // connection may say it.
  it("host_note: what is so now, and for how many batches", async (t) => {
    const s = await setup(t);
    const noted = () => s.states.view("default", "dev")?.hostNote ?? null;
    const batch = (note: string | null) => {
      const extra = note === null ? {} : { host_note: note };
      s.fromAdapter("busy", extra);
      s.fromAdapter("idle", { ...extra, turn: "end" });
    };
    const note = "read_only_for_now";
    s.fromAdapter("busy", { host_note: note });
    assert.deepEqual(noted(), { note, batches: 0 });
    batch(note);
    batch(note);
    assert.deepEqual(noted(), { note, batches: 2 });
    s.fromAdapter("busy", { host_note: "retrying" });
    assert.deepEqual(noted(), { note: "retrying", batches: 0 });
    batch(note);
    assert.deepEqual(noted(), { note, batches: 3 }, "one noted otherwise on the way counts");
    batch(null);
    assert.equal(noted(), null);
    batch(note);
    assert.deepEqual(noted(), { note, batches: 1 });
    for (const other of ["a word of later", 7]) {
      s.fromAdapter("idle", { host_note: other });
      assert.equal(noted(), null);
    }
    assert.throws(() => s.fromHook({ turn: "end", host_note: note }), /observed\.host_note/);
  });

  // Fails if a report of the wrong shape or from the wrong caller is taken.
  it("who may report what", async (t) => {
    const s = await setup(t);
    const refused = (fn: () => unknown, codeWanted: string, message: RegExp) =>
      assert.throws(fn, (e: unknown) => {
        const err = e as { code?: string; message?: string };
        return err.code === codeWanted && message.test(err.message ?? "");
      });
    refused(() => s.report(s.own, { seq: 1, state: "idle" }), "not_allowed", /synthesized/);
    refused(() => s.fromHook({ host_status: "idle" }), "not_allowed", /observed\.host_status/);
    refused(
      () => s.fromHook({ turn: "start" }, { capabilities: { take: ["hold"] } }),
      "bad_request",
      /"hold"/,
    );
    refused(() => s.report(s.own, { seq: 1 }), "bad_request", /either state or observed/);
    refused(
      () => s.report(s.own, { seq: 1, state: "idle", observed: {} }),
      "bad_request",
      /either state or observed/,
    );
    refused(() => s.report(s.own, { seq: -1, observed: {} }), "bad_request", /seq/);
    refused(() => s.fromAdapter("idle", { turn: "start" }), "bad_request", /observed\.turn/);
    refused(
      () =>
        s.report(
          { kind: "adapter", host: "other" },
          {
            seq: 5,
            line: "default",
            seat: "dev",
            instance: s.instance.instance,
            observed: { host_status: "idle" },
          },
        ),
      "not_allowed",
      /not served by other/,
    );
    refused(
      () =>
        s.report(s.adapter, {
          seq: 5,
          line: "default",
          seat: "dev",
          instance: "1.999",
          observed: { host_status: "idle" },
        }),
      "not_found",
      /no instance 1\.999/,
    );
    refused(
      () => s.report({ kind: "operator", line: "default" }, { seq: 1, observed: {} }),
      "not_allowed",
      /cannot report/,
    );
  });

  // Fails if an older report of a kind replaces a newer one, the kinds are not combined, or a
  // seq far ahead of now holds later reports back.
  it("the larger seq per kind; kinds combined; a future seq cut to now", async (t) => {
    const s = await setup(t);
    s.report(s.adapter, {
      seq: 5000,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { host_status: "busy" },
    });
    assert.equal(s.state(), "working");
    s.report(s.adapter, {
      seq: 4000,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { host_status: "waiting" },
    });
    assert.equal(s.state(), "working", "older: ignored");
    // The hook's own seq line is separate.
    s.report(s.own, { seq: 10, observed: { turn: "end", background_tasks: 0 } });
    s.report(s.adapter, {
      seq: 6000,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { host_status: "idle" },
    });
    assert.equal(s.state(), "idle", "the hook's turn end with no tasks confirms idle");
    // A seq years ahead is cut to now; the next report, a moment later, still counts.
    s.report(s.adapter, {
      seq: Number.MAX_SAFE_INTEGER,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { host_status: "busy" },
    });
    s.advance(10);
    s.report(s.adapter, {
      seq: 1_000_010,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { host_status: "waiting" },
    });
    assert.equal(s.state(), "blocked");
  });

  // Fails if an older report from the seat's own connection replaces a newer one.
  it("the seat's own reports: an older seq is dropped", async (t) => {
    const s = await setup(t);
    s.report(s.own, { seq: 20, observed: { turn: "end", background_tasks: 0 } });
    s.report(s.own, { seq: 10, observed: { turn: "end", background_tasks: 3 } });
    s.fromAdapter("idle");
    assert.equal(s.state(), "idle");
  });

  // Fails if of two reports of one kind with the same seq (two changes seen within one ms) the
  // later one is dropped (4.11, 4.14: the later one counts), for the adapter or the seat's own
  // connection.
  it("the same seq: the later report counts, for either kind", async (t) => {
    const s = await setup(t);
    const adapter = (host_status: string) =>
      s.report(s.adapter, {
        seq: 7000,
        line: "default",
        seat: "dev",
        instance: s.instance.instance,
        observed: { host_status },
      });
    adapter("busy");
    assert.equal(s.state(), "working");
    adapter("waiting");
    assert.equal(s.state(), "blocked", "the adapter's later report, same seq");
    s.report(s.own, { seq: 30, observed: { turn: "end", background_tasks: 3 } });
    s.report(s.own, { seq: 30, observed: { turn: "end", background_tasks: 0 } });
    adapter("idle");
    assert.equal(s.state(), "idle", "the hook's later turn end, same seq: no tasks left");
  });

  // Fails if what the seat waits for, from one kind of reporter, is cleared by a report of the
  // other kind that does not carry it, or a change of it alone reaches no listener.
  it("waiting_for kept per reporter and combined", async (t) => {
    const s = await setup(t);
    const seen: (string | null)[] = [];
    s.states.onChange((v) => seen.push(v.waitingFor));
    s.fromAdapter("waiting");
    s.fromHook({}, { waiting_for: "approval of a shell command" });
    s.fromAdapter("waiting");
    assert.equal(s.states.view("default", "dev")?.waitingFor, "approval of a shell command");
    s.fromHook({});
    s.fromAdapter("waiting", {});
    s.report(s.adapter, {
      seq: 99_000,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { host_status: "waiting" },
      waiting_for: "a permission prompt",
    });
    assert.deepEqual(seen, [null, "approval of a shell command", null, "a permission prompt"]);
  });

  // Fails if, with both kinds of reporter giving waiting_for, the adapter's wins over the seat's
  // own.
  it("waiting_for: the seat's own first", async (t) => {
    const s = await setup(t);
    s.fromHook({}, { waiting_for: "approval of a shell command" });
    s.fromAdapter("waiting", {});
    s.report(s.adapter, {
      seq: 99_000,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { host_status: "waiting" },
      waiting_for: "a permission prompt",
    });
    assert.equal(s.states.view("default", "dev")?.waitingFor, "approval of a shell command");
  });

  // Fails if a change of waiting_for alone, the state staying the same, writes a state entry
  // to the run log.
  it("waiting_for alone changing writes no state entry", async (t) => {
    const s = await setup(t);
    s.fromAdapter("waiting");
    s.fromHook({}, { waiting_for: "approval of a shell command" });
    s.fromAdapter("waiting");
    s.fromHook({}, { waiting_for: "a permission prompt" });
    s.fromAdapter("waiting");
    const states = s.w.store
      .events()
      .filter((e) => e.type === "state" && e.seat === "dev")
      .map((e) => e.reason);
    assert.deepEqual(states, ["blocked"]);
  });

  // Fails if a reporter may report an item that is not its own (push and confirms are the
  // adapter's; take is the taker's; confirms a seat's own connection reports only without a
  // host session), a report naming no item is taken, or an item reported is not replaced whole
  // while the others stay.
  it("each reporter its own items, each replaced whole", async (t) => {
    const s = await setup(t);
    const caps = () => s.w.store.identities.instance(s.instance.seq)?.capabilities;
    const fromAdapter = (capabilities: unknown) =>
      s.report(s.adapter, {
        seq: Date.now(),
        line: "default",
        seat: "dev",
        instance: s.instance.instance,
        observed: { host_status: "idle" },
        capabilities,
      });
    const refused = (fn: () => unknown, codeWanted: string, message: RegExp) =>
      assert.throws(fn, (e: unknown) => {
        const err = e as { code?: string; message?: string };
        return err.code === codeWanted && message.test(err.message ?? "");
      });
    fromAdapter({ push: ["now"], confirms: true });
    assert.deepEqual(caps(), { push: ["now"], take: ["passive"], confirms: true });
    refused(() => fromAdapter({ take: ["passive"] }), "not_allowed", /capabilities\.take/);
    refused(() => fromAdapter({}), "bad_request", /names none/);
    // The hook's report: take only, as the hook sends it.
    s.fromHook({ turn: "start" }, { capabilities: { take: ["turn", "passive"] } });
    assert.deepEqual(caps(), { push: ["now"], take: ["turn", "passive"], confirms: true });
    refused(
      () => s.fromHook({ turn: "start" }, { capabilities: { push: ["now"] } }),
      "not_allowed",
      /capabilities\.push/,
    );
    refused(
      () => s.fromHook({ turn: "start" }, { capabilities: { take: [], confirms: false } }),
      "not_allowed",
      /capabilities\.confirms/,
    );
    refused(() => s.fromHook({ turn: "start" }, { capabilities: {} }), "bad_request", /names none/);
  });

  // Fails if the hook's report with take only is refused (it would be lost whole: its turn
  // start too).
  it("the hook's turn start with take only takes effect", async (t) => {
    const s = await setup(t);
    const id = await pushed(s.w, { busy: true, mode: "turn" });
    s.fromHook({ turn: "start" }, { capabilities: { take: ["passive"] } });
    assert.ok(finished(s.w, id));
  });

  // Fails if a harness (no host session) may not report confirms with take, or may report push.
  it("a harness: take and confirms", async (t) => {
    const w = await world(t);
    const bot = await w.seat("bot");
    ok(
      await bot.request("seat.report", {
        seq: 1,
        state: "idle",
        capabilities: { take: ["passive"], confirms: true },
      }),
    );
    assert.deepEqual(w.store.identities.seat("default", "bot")?.instance?.capabilities, {
      push: [],
      take: ["passive"],
      confirms: true,
    });
    assert.equal(
      code(await bot.request("seat.report", { seq: 2, state: "idle", capabilities: { push: [] } })),
      "not_allowed",
    );
  });
});

describe("synthesis (4.11)", () => {
  // Fails if an adapter's report without host_status (the host gave none) is refused, or taken
  // for anything but unknown.
  it("no host_status: unknown", async (t) => {
    const s = await setup(t);
    s.fromAdapter("busy");
    assert.equal(s.state(), "working");
    s.report(s.adapter, {
      seq: Date.now(),
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: {},
    });
    assert.equal(s.state(), "unknown");
  });

  // Fails if the host's busy and waiting do not map to working and blocked.
  it("busy is working, waiting is blocked", async (t) => {
    const s = await setup(t);
    assert.equal(s.state(), "unknown", "nothing reported yet");
    s.fromAdapter("busy");
    assert.equal(s.state(), "working");
    s.fromAdapter("waiting");
    assert.equal(s.state(), "blocked");
    s.fromAdapter("something new");
    assert.equal(s.state(), "unknown");
  });

  // Fails if the host's idle is taken at its word: a background session needs its state not
  // working; with a hook, the last turn end needs no background tasks.
  it("idle is checked: the background state, or the hook's last turn end", async (t) => {
    const s = await setup(t);
    s.fromAdapter("idle", { host_state: "working" });
    assert.equal(s.state(), "running");
    s.fromAdapter("idle", { host_state: "idle" });
    assert.equal(s.state(), "idle");
    const h = await setup(t);
    h.fromHook({ turn: "end", background_tasks: 2 });
    h.fromAdapter("idle");
    assert.equal(h.state(), "running", "background tasks still running");
    h.fromHook({ turn: "end", background_tasks: 0 });
    h.fromAdapter("idle");
    assert.equal(h.state(), "idle");
  });

  // Fails if the background tasks of the last turn end still count once the hook says a new
  // turn started: the host's idle before this turn's end is then not idle.
  it("a turn start voids the last turn end's background tasks", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("idle");
    assert.equal(s.state(), "idle");
    s.fromHook({ turn: "start" });
    s.fromAdapter("busy");
    const id = await pushed(s.w, { busy: true, mode: "now" });
    s.fromAdapter("idle");
    assert.equal(s.state(), "running", "the host's idle before the hook's turn end");
    assert.ok(!finished(s.w, id));
    s.fromHook({ turn: "end", background_tasks: 0 });
    assert.equal(s.state(), "idle");
    assert.ok(finished(s.w, id));
  });

  // Fails if any report from the seat's own connection (the command line's, with nothing
  // observed) is taken for a hook that reports turns.
  it("a hook is one that reports turns", async (t) => {
    const s = await setup(t);
    s.fromHook({});
    s.fromAdapter("idle");
    s.advance(IDLE_SETTLE_MS);
    s.fromAdapter("idle");
    assert.equal(s.state(), "idle");
  });

  // Fails if the settle timer does not make the seat idle by itself, with no further report.
  it("without a hook, the settle timer makes it idle", async (t) => {
    const s = await setup(t);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    s.fromAdapter("idle");
    assert.equal(s.state(), "running");
    s.advance(IDLE_SETTLE_MS);
    t.mock.timers.tick(IDLE_SETTLE_MS);
    assert.equal(s.state(), "idle");
  });

  // Fails if a session with no hook is idle before the host has said so for a while.
  it("without a hook, idle once it has lasted", async (t) => {
    const s = await setup(t);
    s.fromAdapter("idle");
    assert.equal(s.state(), "running");
    s.advance(IDLE_SETTLE_MS - 1);
    s.fromAdapter("idle");
    assert.equal(s.state(), "running");
    s.advance(1);
    s.fromAdapter("idle");
    assert.equal(s.state(), "idle");
  });

  // Fails if a harness with no host session cannot report its own state.
  it("a harness reports its own state", async (t) => {
    const w = await world(t);
    const conn = await w.seat("bot");
    ok(await conn.request("seat.report", { seq: 1, state: "working" }));
    assert.equal(w.local.states?.view("default", "bot")?.state, "working");
    assert.equal(
      code(await conn.request("seat.report", { seq: 2, state: "stopped" })),
      "bad_request",
    );
  });

  // Fails if a change of state leaves no run log entry.
  it("each change is in the run log", async (t) => {
    const s = await setup(t);
    s.fromAdapter("busy");
    s.fromAdapter("busy");
    s.fromAdapter("waiting");
    const states = s.w.store
      .events()
      .filter((e) => e.type === "state" && e.seat === "dev")
      .map((e) => e.reason);
    assert.deepEqual(states, ["working", "blocked"]);
  });
});

describe("turn boundaries for pushed deliveries (4.14)", () => {
  // Fails if a delivery pushed while idle is not finished by the seat turning busy.
  it("pushed while idle: the next busy finishes it", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("idle");
    const id = await pushed(s.w, { busy: false, mode: "turn" });
    s.fromAdapter("busy");
    assert.ok(finished(s.w, id));
  });

  // Fails if a turn delivery pushed while busy finishes when that turn ends, or before the seat
  // has been idle and busy again.
  it("turn pushed while busy: idle, then busy again", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("busy");
    const id = await pushed(s.w, { busy: true, mode: "turn" });
    s.fromAdapter("idle");
    assert.ok(!finished(s.w, id), "the turn it was pushed into ended: not its turn");
    s.fromAdapter("busy");
    assert.ok(finished(s.w, id));
  });

  // Fails if the turn start of a delivery is recorded at another moment than the step that
  // made it (seat.wait's `after` compares the two: a millisecond apart, that step would not
  // count).
  it("a turn start is recorded at the step's own time", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("busy");
    const id = await pushed(s.w, { busy: true, mode: "now" });
    s.advance(7);
    s.fromAdapter("idle");
    const since = s.states.view("default", "dev")?.since;
    assert.equal(s.w.store.messaging.delivery(id, "dev")?.turnStartedAt, since);
    const turn = await pushed(s.w, { busy: false, mode: "turn" });
    s.advance(7);
    s.fromAdapter("busy");
    assert.equal(
      s.w.store.messaging.delivery(turn, "dev")?.turnStartedAt,
      s.states.view("default", "dev")?.since,
    );
    const hooked = await pushed(s.w, { busy: true, mode: "turn" });
    s.advance(7);
    s.fromHook({ turn: "start" });
    assert.equal(
      s.w.store.messaging.delivery(hooked, "dev")?.turnStartedAt,
      new Date(1_000_000 + 21).toISOString(),
    );
  });

  // Fails if a now delivery pushed while busy does not finish when that turn ends.
  it("now pushed while busy: the end of that turn finishes it", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("busy");
    const id = await pushed(s.w, { busy: true, mode: "now" });
    s.fromAdapter("idle");
    assert.ok(finished(s.w, id));
  });

  // Fails if unknown (or starting) counts as a turn boundary.
  it("unknown is no boundary", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("idle");
    const id = await pushed(s.w, { busy: false, mode: "turn" });
    s.fromAdapter("unheard-of");
    s.fromAdapter("busy");
    assert.ok(!finished(s.w, id), "idle → unknown → busy is not idle → busy");
  });

  // Fails if becoming idle counts only from busy: from unknown or starting it counts too.
  it("idle from unknown or starting is a turn end", async (t) => {
    const s = await setup(t);
    s.fromAdapter("busy");
    const now = await pushed(s.w, { busy: true, mode: "now" });
    s.fromAdapter("unheard-of");
    s.fromAdapter("idle", { host_state: "idle" });
    assert.ok(finished(s.w, now), "unknown → idle");
    const b = await setup(t);
    const turn = await pushed(b.w, { busy: true, mode: "turn" });
    b.states.starting("default", "dev");
    b.fromAdapter("idle", { host_state: "idle" });
    assert.ok(!finished(b.w, turn));
    b.fromAdapter("busy");
    assert.ok(finished(b.w, turn), "starting → idle → busy");
  });

  // Fails if the hook's turn:start does not finish what was handed before it.
  it("the hook's turn:start finishes what was handed", async (t) => {
    const s = await setup(t);
    const id = await pushed(s.w, { busy: true, mode: "turn" });
    s.fromHook({ turn: "start" });
    assert.ok(finished(s.w, id));
  });
});

describe("an adapter going away (4.14)", () => {
  // Fails if the adapter's connection closing leaves its seats in their last state, push on,
  // or what it pushed and no turn finished not unconfirmed; or if a later busy finishes it.
  it("unknown, push off, unconfirmed; unconfirmed stays", async (t) => {
    const w = await world(t);
    const inst = w.store.identities.newInstance("default", "dev", "operator", CC, {
      host: "claude-code",
      sessionId: "s1",
      hostPid: null,
      hostStart: null,
    });
    w.store.identities.setHost(inst.seq, { hostEnv: {} });
    const adapter = await w.open({
      client: { kind: "adapter" },
      adapter: testDeclaration("claude-code"),
    });
    const instance = w.store.identities.seat("default", "dev")?.instance?.instance as string;
    const report = (seq: number, status: string) =>
      adapter.request("seat.report", {
        seq,
        line: "default",
        seat: "dev",
        instance,
        observed: { host_status: status },
      });
    ok(await report(1, "busy"));
    const id = await pushed(w, { busy: true, mode: "turn" });
    adapter.close();
    const states = w.local.states as States;
    await until(() => states.view("default", "dev")?.state === "unknown", 3000);
    assert.equal(w.store.messaging.delivery(id, "dev")?.stage, "unconfirmed");
    assert.deepEqual(w.store.identities.seat("default", "dev")?.instance?.capabilities.push, []);
    const again = await w.open({
      client: { kind: "adapter" },
      adapter: testDeclaration("claude-code"),
    });
    for (const [seq, status] of [
      [2, "idle"],
      [3, "busy"],
      [4, "idle"],
    ] as const) {
      ok(
        await again.request("seat.report", {
          seq,
          line: "default",
          seat: "dev",
          instance,
          observed: { host_status: status, host_state: status === "busy" ? "working" : "idle" },
        }),
      );
    }
    assert.equal(w.store.messaging.delivery(id, "dev")?.stage, "unconfirmed", "sticky");
  });
});

describe("an adapter going away, more (4.14)", () => {
  // Fails if only instances reported since this process started are covered: one whose adapter
  // connects and goes without reporting keeps push, confirms or its unconfirmed deliveries.
  it("every instance of its host, reported or not; confirms off too", async (t) => {
    const w = await world(t);
    const inst = w.store.identities.newInstance(
      "default",
      "dev",
      "operator",
      { push: ["now", "turn"], take: ["passive"], confirms: true },
      { host: "claude-code", sessionId: "s1", hostPid: null, hostStart: null },
    );
    w.store.identities.setHost(inst.seq, { hostEnv: {} });
    const id = await pushed(w, { busy: true, mode: "turn" });
    const adapter = await w.open({
      client: { kind: "adapter" },
      adapter: testDeclaration("claude-code"),
    });
    adapter.close();
    await until(() => w.store.messaging.delivery(id, "dev")?.stage === "unconfirmed", 3000);
    const caps = w.store.identities.seat("default", "dev")?.instance?.capabilities;
    assert.deepEqual(caps, { push: [], take: ["passive"], confirms: false });
  });

  // Fails if the seat's own report after the adapter went brings back the adapter's last one.
  it("what the adapter reported stays void", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("idle");
    assert.equal(s.state(), "idle");
    s.states.adapterGone("claude-code");
    assert.equal(s.state(), "unknown");
    s.fromHook({ turn: "end", background_tasks: 0 });
    assert.equal(s.state(), "unknown");
  });

  // Fails if an instance no adapter serves (hostEnv null, joined by its marker or process alone)
  // loses confirms, loses its state, or has deliveries handed to it marked unconfirmed when the
  // host's adapter goes away and reconnects.
  it("an instance no adapter serves (hostEnv null): confirms, state and handed messages untouched", async (t) => {
    const w = await world(t);
    const served = w.store.identities.newInstance(
      "default",
      "served",
      "operator",
      { push: ["now", "turn"], take: ["passive"], confirms: true },
      { host: "claude-code", sessionId: "s-served", hostPid: null, hostStart: null },
    );
    w.store.identities.setHost(served.seq, { hostEnv: {} });
    const unserved = w.store.identities.newInstance(
      "default",
      "dev",
      "session",
      { push: [], take: ["passive"], confirms: true },
      { host: "claude-code", sessionId: null, hostPid: 4242, hostStart: null },
    );
    const markerOnly = w.store.identities.newInstance(
      "default",
      "qa",
      "session",
      { push: [], take: ["passive"], confirms: true },
      { host: "claude-code", sessionId: "s-marker", hostPid: null, hostStart: null },
    );
    assert.equal(unserved.hostEnv, null);
    assert.equal(markerOnly.hostEnv, null);
    const { credential } = w.store.identities.issueCredential("seat", "default", "dev");
    const seatConn = await w.open({ credential });
    ok(await seatConn.request("seat.report", { seq: 1, state: "working" }));

    const id = await pushed(w, { busy: true, mode: "turn" });
    const orch = await w.seat("orch2");
    const qaId = ok(await orch.request("msg.publish", { subject: "seat.qa", body: "y" }))[
      "id"
    ] as string;
    const { credential: qaCred } = w.store.identities.issueCredential("seat", "default", "qa");
    const qaConn = await w.open({ credential: qaCred });
    ok(await qaConn.request("inbox.take", { at: "turn_start", timeout_ms: 0 }));
    assert.equal(w.store.messaging.delivery(id, "dev")?.stage, "handed");
    assert.equal(w.store.messaging.delivery(qaId, "qa")?.stage, "handed");

    const states = w.local.states as States;
    assert.equal(states.view("default", "dev")?.state, "working");

    const decl = testDeclaration("claude-code");
    const adapter1 = await w.open({ client: { kind: "adapter" }, adapter: decl });
    adapter1.close();
    await until(
      () => w.store.identities.seat("default", "served")?.instance?.capabilities.confirms === false,
      3000,
    );

    // Adapter gone: served lost confirms, while unserved seats keep confirms, state, and handed deliveries.
    for (const seat of ["dev", "qa"]) {
      assert.deepEqual(w.store.identities.seat("default", seat)?.instance?.capabilities, {
        push: [],
        take: ["passive"],
        confirms: true,
      });
    }
    assert.equal(states.view("default", "dev")?.state, "working");
    assert.equal(w.store.messaging.delivery(id, "dev")?.stage, "handed");
    assert.equal(w.store.messaging.delivery(qaId, "qa")?.stage, "handed");

    // Adapter reconnects: confirms, state, and handed deliveries remain unchanged.
    const adapter2 = await w.open({ client: { kind: "adapter" }, adapter: decl });
    for (const seat of ["dev", "qa"]) {
      assert.deepEqual(w.store.identities.seat("default", seat)?.instance?.capabilities, {
        push: [],
        take: ["passive"],
        confirms: true,
      });
    }
    assert.equal(states.view("default", "dev")?.state, "working");
    assert.equal(w.store.messaging.delivery(id, "dev")?.stage, "handed");
    assert.equal(w.store.messaging.delivery(qaId, "qa")?.stage, "handed");
    adapter2.close();
    qaConn.close();
    seatConn.close();
  });
});

describe("take expires (4.14 capabilities)", () => {
  // Fails if a whole idle → busy → idle from the adapter with no turn:start from the hook keeps
  // take, or one with a turn:start in it clears it.
  it("cleared after a turn the hook did not see; kept otherwise", async (t) => {
    const s = await setup(t);
    const take = () => s.w.store.identities.instance(s.instance.seq)?.capabilities.take;
    s.fromAdapter("idle");
    s.fromAdapter("busy");
    s.fromHook({ turn: "start" });
    s.fromAdapter("idle");
    assert.deepEqual(take(), ["passive"], "the hook saw that turn");
    s.fromAdapter("busy");
    s.fromAdapter("idle");
    assert.deepEqual(take(), [], "a turn without the hook");
    assert.ok(s.w.store.events().some((e) => e.type === "degraded" && e.reason === "take_expired"));
    // The taker reports again: take comes back.
    s.fromHook({ turn: "start" }, { capabilities: { take: ["passive"] } });
    assert.deepEqual(take(), ["passive"]);
  });
});

describe("whether a turn is known to be open", () => {
  // Fails if a turn's end told by the hook does not count while its host goes on being busy with
  // what is in the background (#1198), or counts in the next turn, with nothing in the background
  // (the host is yet to say that it is idle), while a person is waited for, or without a hook.
  it("none is between turns, whatever goes on in the background", async (t) => {
    const s = await setup(t);
    const none = () => s.states.noTurnOpen("default", "dev");
    s.fromAdapter("busy");
    assert.equal(none(), false, "no hook has told of an end");
    s.fromHook({ turn: "start" });
    assert.equal(none(), false);
    s.fromHook({ turn: "end", background_tasks: 1 });
    assert.deepEqual([s.state(), none()], ["working", true]);
    s.fromAdapter("waiting");
    assert.equal(none(), false);
    s.fromAdapter("busy");
    assert.equal(none(), true);
    s.fromHook({ turn: "start" });
    assert.equal(none(), false, "the next turn");
    s.fromHook({ turn: "end", background_tasks: 0 });
    assert.deepEqual([s.state(), none()], ["working", false]);
    s.fromAdapter("idle");
    assert.deepEqual([s.state(), none()], ["idle", true]);
  });
});

describe("a seat that skips confirmation (4.11)", () => {
  // Fails if push stays on for a seat whose hook reports a skipping mode, or the adapter's
  // later push report turns it back on.
  it("the hook's permission mode", async (t) => {
    const s = await setup(t);
    const push = () => s.w.store.identities.instance(s.instance.seq)?.capabilities.push;
    s.fromHook({ permission_mode: "auto" });
    assert.deepEqual(push(), ["now", "turn"]);
    s.fromHook({ permission_mode: "bypassPermissions" });
    assert.deepEqual(push(), []);
    s.fromAdapter("idle", {});
    s.report(s.adapter, {
      seq: 99_999,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { host_status: "idle" },
      capabilities: { push: CC.push, confirms: CC.confirms },
    });
    assert.deepEqual(push(), [], "stays off");
    assert.equal(s.states.view("default", "dev")?.skipsConfirmation, true);
    assert.deepEqual(degraded(s.w), ["skip_permission_hook"]);
  });

  // Fails if push stays off once the hook reports a mode that asks (#1218), whatever it was judged
  // by; if it comes back as anything but what the adapter reported, or while that one is away; if a
  // report without a mode brings it back; if a push held all the same is not found out again, or is
  // forgotten with the next report of the mode it was held in.
  it("a mode that asks, set in the running session: push comes back", async (t) => {
    type Set = Awaited<ReturnType<typeof setup>>;
    const judged = {
      hook: { options: {}, by: (s: Set) => s.fromHook({ permission_mode: "bypassPermissions" }) },
      declared: { options: { declared: "bypassPermissions", launched: true }, by: () => null },
      blocked: {
        options: {},
        by: (s: Set) => {
          s.fromAdapter("idle");
          s.fromHook({ turn: "end", background_tasks: 0 });
          s.states.pushed("default", "dev");
          s.fromAdapter("waiting");
        },
      },
    };
    for (const [what, { options, by }] of Object.entries(judged)) {
      const s = await setup(t, options);
      const now = () => s.w.store.identities.instance(s.instance.seq);
      s.fromAdapter("idle", {}, { capabilities: { push: ["turn"], confirms: false } });
      by(s);
      s.fromAdapter("idle");
      s.fromHook({ turn: "end", background_tasks: 0 });
      assert.deepEqual(now()?.capabilities.push, [], what);
      s.fromHook({ permission_mode: "auto" });
      assert.deepEqual(now()?.capabilities.push, ["turn"], what);
      assert.equal(now()?.skipsConfirmation, null, "nor after a restart");
      assert.equal(s.states.view("default", "dev")?.skipsConfirmation, false);
      assert.equal(degraded(s.w).at(-1), "skip_permission_over");
      s.states.pushed("default", "dev");
      s.fromAdapter("waiting");
      assert.deepEqual(now()?.capabilities.push, [], `${what}: held all the same`);
      // Not back and held again with each report of the same mode.
      s.fromHook({ permission_mode: "auto" });
      assert.deepEqual(now()?.capabilities.push, [], `${what}: the mode says nothing new`);
      s.fromHook({ permission_mode: "default" });
      assert.deepEqual(now()?.capabilities.push, ["turn"], `${what}: another mode`);
    }
    const away = await setup(t);
    away.fromHook({ permission_mode: "bypassPermissions" });
    away.online.now = false;
    away.fromHook({ permission_mode: "auto" });
    const i = away.w.store.identities.instance(away.instance.seq);
    assert.deepEqual([i?.capabilities.push, i?.skipsConfirmation], [[], null]);
  });

  // Fails if batolin, started again, goes by how the session was launched, and not by the mode its
  // person has set in it since: push would be off until its next turn, for no reason it has now.
  it("the mode told of last goes before the declared one, over a restart", async (t) => {
    for (const [mode, skips] of [
      ["auto", false],
      ["bypassPermissions", true],
    ] as const) {
      const s = await setup(t, { declared: "bypassPermissions", launched: true });
      s.fromAdapter("idle");
      s.fromHook({ permission_mode: mode });
      const again = s.anew();
      again.pushed("default", "dev");
      assert.equal(again.view("default", "dev")?.skipsConfirmation, skips, mode);
    }
  });

  // Fails if the declared start mode is not taken for an instance the launcher started, or is
  // taken for one it did not (a session someone opened, claimed by the seat later).
  it("the declared start mode, for a launched instance only", async (t) => {
    const d = await setup(t, { declared: "bypassPermissions", launched: true });
    d.fromAdapter("busy");
    assert.deepEqual(d.w.store.identities.instance(d.instance.seq)?.capabilities.push, []);
    assert.deepEqual(degraded(d.w), ["skip_permission_declared"]);
    const claimed = await setup(t, { declared: "bypassPermissions" });
    claimed.fromAdapter("busy");
    assert.deepEqual(claimed.w.store.identities.instance(claimed.instance.seq)?.capabilities.push, [
      "now",
      "turn",
    ]);
    assert.deepEqual(degraded(claimed.w), []);
  });

  // Fails if a host whose batches each go to a process of their own loses its push by any of the
  // ways to tell the mode, or by what an earlier version judged.
  it("not of a per_batch host, whatever says the mode", async (t) => {
    const report = { capabilities: { push: CC.push, confirms: CC.confirms } };
    for (const [what, more] of [
      ["declared", { declared: "bypassPermissions", launched: true }],
      ["hook", {}],
      ["blocked", {}],
      ["judged before", {}],
    ] as const) {
      const s = await setup(t, { perBatch: true, ...more });
      if (what === "judged before") {
        s.w.store.identities.setSkipsConfirmation(s.instance.seq, "skip_permission_declared");
      }
      s.fromAdapter("idle", { host_state: "idle" }, report);
      if (what === "hook") s.fromHook({ permission_mode: "bypassPermissions" });
      s.states.pushed("default", "dev");
      if (what === "blocked") s.fromAdapter("waiting");
      s.fromAdapter("idle", { host_state: "idle" }, report);
      const now = s.w.store.identities.instance(s.instance.seq);
      assert.deepEqual(now?.capabilities.push, CC.push, what);
      assert.equal(s.states.view("default", "dev")?.skipsConfirmation, false, what);
      const judged = degraded(s.w).filter((r) => String(r).startsWith("skip_permission"));
      assert.deepEqual(judged, [], what);
    }
  });

  /** dev idle, or as `first` says, when the first push goes; then `then` after `ms`. */
  async function firstPush(
    t: TestContext,
    first: string | null,
    then: string[],
    ms = 1_000,
  ): Promise<{ push: unknown; reasons: unknown }> {
    const b = await setup(t);
    if (first === "idle") b.fromAdapter("idle", { host_state: "idle" });
    else if (first !== null) b.fromAdapter(first);
    if (first === "idle") assert.equal(b.state(), "idle");
    b.states.pushed("default", "dev");
    b.advance(ms);
    for (const s of then) b.fromAdapter(s);
    return {
      push: b.w.store.identities.instance(b.instance.seq)?.capabilities.push,
      reasons: degraded(b.w),
    };
  }

  // Fails if a first push to an idle seat that turns it blocked at once is not taken.
  it("blocked right after the first push, to an idle seat", async (t) => {
    const r = await firstPush(t, "idle", ["waiting"], BLOCKED_AFTER_PUSH_MS);
    assert.deepEqual(r.push, []);
    assert.deepEqual(r.reasons, ["skip_permission_blocked"]);
  });

  // Fails if a push between turns, what runs in the background asking for something right after, is
  // taken for a mode that skips confirmation; or if none is looked at after it: the next one to the
  // idle seat tells.
  it("first pushed to between turns: the next to the idle seat tells", async (t) => {
    const s = await setup(t);
    const push = () => s.w.store.identities.instance(s.instance.seq)?.capabilities.push;
    s.fromHook({ turn: "start" });
    s.fromHook({ turn: "end", background_tasks: 1 });
    s.fromAdapter("busy");
    assert.deepEqual([s.state(), s.states.noTurnOpen("default", "dev")], ["working", true]);
    s.states.pushed("default", "dev");
    s.fromAdapter("waiting");
    assert.deepEqual(push(), ["now", "turn"], "the background's own question");
    s.fromHook({ turn: "start" });
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("idle");
    assert.equal(s.state(), "idle");
    s.states.pushed("default", "dev");
    s.fromAdapter("waiting");
    assert.deepEqual(push(), []);
    assert.deepEqual(degraded(s.w), ["skip_permission_blocked"]);
  });

  // Fails if a first push into a turn leaves the matter open: one long after would be judged by.
  it("first pushed to within a turn: a later one to the idle seat tells nothing", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "start" });
    s.fromAdapter("busy");
    s.states.pushed("default", "dev");
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("idle");
    assert.equal(s.state(), "idle");
    s.states.pushed("default", "dev");
    s.fromAdapter("waiting");
    const push = s.w.store.identities.instance(s.instance.seq)?.capabilities.push;
    assert.deepEqual(push, ["now", "turn"]);
  });

  // Fails if a confirmation asked for later, after work in between, or by a seat that was busy
  // or unknown when first pushed to, is taken for a mode that skips confirmation.
  it("a confirmation asked for in the course of work: not taken", async (t) => {
    const cases: [string | null, string[], number][] = [
      ["busy", ["waiting"], 1_000],
      [null, ["waiting"], 1_000],
      ["idle", ["busy", "waiting"], 1_000],
      ["idle", ["waiting"], BLOCKED_AFTER_PUSH_MS + 1],
    ];
    for (const [first, then, ms] of cases) {
      const r = await firstPush(t, first, then, ms);
      assert.deepEqual(r.push, ["now", "turn"], JSON.stringify([first, then, ms]));
      assert.deepEqual(r.reasons, [], JSON.stringify([first, then, ms]));
    }
  });
});

describe("IdleSource (4.8)", () => {
  // Fails if the launcher's IdleSource is not the synthesized idle.
  it("idle when the synthesized state is", async (t) => {
    const s = await setup(t);
    assert.equal(s.states.isIdle("default", "dev"), false);
    s.fromAdapter("idle", { host_state: "idle" });
    assert.equal(s.states.isIdle("default", "dev"), true);
    s.fromAdapter("busy");
    assert.equal(s.states.isIdle("default", "dev"), false);
  });
});

describe("an instance being bound by its adapter's started (4.7)", () => {
  // Fails if the seat's new instance is not starting from the moment it exists while its
  // started binds it, or if the expectation outlives that binding (one that threw, or bound
  // nothing): a session claimed or registered later must start unknown (4.11).
  it("starting from the first look; nothing left behind", async (t) => {
    const s = await setup(t);
    const ids = s.w.store.identities;
    const next = (sessionId: string) =>
      ids.newInstance("default", "dev", "operator", CC, {
        host: "claude-code",
        sessionId,
        hostPid: null,
        hostStart: null,
      });
    // Looked at while it is being bound, as the push path does at once.
    const during = s.states.startingWhile("default", "dev", () => {
      next("s2");
      return s.state();
    });
    assert.equal(during, "starting");
    assert.equal(s.state(), "starting", "and so it stays until reported");
    assert.throws(() =>
      s.states.startingWhile("default", "dev", () => {
        throw new Error("the launch was superseded");
      }),
    );
    s.states.startingWhile("default", "dev", () => null);
    next("s3");
    assert.equal(s.state(), "unknown", "a later instance not bound by started");
  });
});

describe("a turn a host error ended (4.11, 4.16)", () => {
  const refused = (fn: () => unknown, codeWanted: string, message: RegExp) =>
    assert.throws(fn, (e: unknown) => {
      const err = e as { code?: string; message?: string };
      return err.code === codeWanted && message.test(err.message ?? "");
    });
  const view = (s: Awaited<ReturnType<typeof setup>>) => s.states.view("default", "dev");

  it("attention: the class as its reason, until a new turn or seat clear; none for a wait on a person", async (t) => {
    for (const [error, reason] of [
      ["account", "account"],
      ["quota", "quota"],
      ["request", "host_error"],
      ["something_new", "host_error"],
    ] as const) {
      const s = await setup(t);
      s.fromAdapter("idle");
      s.fromHook({ turn: "end", background_tasks: 0, error });
      const a = view(s)?.attention;
      assert.equal(a?.reason, reason);
      assert.equal(a?.error, error === "something_new" ? "unknown" : error);
      if (error === "account") s.fromHook({ turn: "start" });
      else s.states.clearHostError("default", "dev");
      assert.equal(view(s)?.attention, null);
      assert.notEqual(s.state(), "blocked");
    }
    const w = await setup(t);
    w.fromAdapter("waiting");
    assert.equal(w.state(), "blocked");
    assert.equal(view(w)?.attention, null);
  });

  // Fails if a turn the hook says a host error ended is taken for done (idle), or the seat is
  // not counted as idle where 4.16 says (stopping once idle, delivery).
  it("the hook's error at a turn end: blocked, and idle-like", async (t) => {
    const s = await setup(t);
    s.fromAdapter("busy");
    s.fromHook({
      turn: "end",
      background_tasks: 0,
      error: "transient",
      host_error: "server_error",
    });
    assert.equal(s.state(), "blocked", "the adapter's busy is from before the error");
    s.fromAdapter("idle");
    assert.equal(s.state(), "blocked");
    assert.equal(view(s)?.waitingFor, null);
    assert.equal(view(s)?.hostError, true);
    assert.deepEqual(view(s)?.attention, {
      reason: "host_error",
      since: view(s)?.since,
      error: "transient",
    });
    assert.equal(s.states.isIdle("default", "dev"), true);
    assert.equal(s.states.deliveryState("default", "dev"), "idle");
    // A class this process does not know counts as unknown: still a host error.
    const u = await setup(t);
    u.fromHook({ turn: "end", background_tasks: 0, error: "something_new" });
    u.fromAdapter("idle");
    assert.equal(u.state(), "blocked");
  });

  // Fails if the background session's combination (idle, state blocked, no waitingFor) is taken
  // for a host error: a session taken for a seat lists it after a normal turn (4.11 as of
  // !268, M1 walkthrough), so it is synthesized idle; only the hook's error makes it blocked.
  it("a background session idle with state blocked and nothing waited for: idle", async (t) => {
    const s = await setup(t);
    s.fromAdapter("busy", { host_state: "working" });
    s.fromAdapter("idle", { host_state: "blocked" });
    assert.equal(s.state(), "idle");
    assert.equal(view(s)?.hostError, false);
    assert.equal(s.states.isIdle("default", "dev"), true);
    // With the hook's error, the same report is blocked.
    const e = await setup(t);
    e.fromHook({ turn: "end", background_tasks: 0, error: "transient" });
    e.fromAdapter("idle", { host_state: "blocked" });
    assert.equal(e.state(), "blocked");
    assert.equal(view(e)?.hostError, true);
  });

  // Fails if the error is not cleared by a new turn (the hook's turn start, a newer busy), or is
  // cleared by a busy report older than the error.
  it("cleared by a new turn, not by an older report", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "end", background_tasks: 0, error: "transient" });
    s.fromAdapter("idle");
    assert.equal(s.state(), "blocked");
    s.fromHook({ turn: "start" });
    s.fromAdapter("busy");
    assert.equal(s.state(), "working");
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("idle");
    assert.equal(s.state(), "idle", "a normal turn end after it");
    const b = await setup(t);
    b.fromHook({ turn: "end", background_tasks: 0, error: "transient" });
    b.fromAdapter("idle", { host_state: "blocked" });
    assert.equal(b.state(), "blocked");
    b.fromAdapter("idle", { host_state: "idle" });
    assert.equal(b.state(), "blocked", "idle again without a new turn: still not done");
    b.fromAdapter("busy", { host_state: "working" });
    assert.equal(b.state(), "working");
    b.fromAdapter("idle", { host_state: "idle" });
    assert.equal(b.state(), "idle");
  });

  // Fails if waiting on a person after a host error keeps the error (the new reason replaces
  // the old, 4.16), or if the change of reason is not a change (since).
  it("waiting on a person replaces it", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "end", background_tasks: 0, error: "transient" });
    s.fromAdapter("idle");
    const since = view(s)?.since;
    s.advance(5);
    s.fromAdapter("waiting", {}, { waiting_for: "permission prompt" });
    assert.equal(s.state(), "blocked");
    assert.equal(view(s)?.hostError, false);
    assert.equal(view(s)?.attention, null, "the person is asked, whatever ended the turn before");
    assert.equal(s.states.isIdle("default", "dev"), false);
    assert.notEqual(view(s)?.since, since, "a new reason: since restarts");
  });

  // Fails if error or host_error is taken without a turn end, if a malformed one is not refused,
  // or if what only an adapter reports (host_status) is taken from the seat's own connection.
  it("what the seat's own connection may report of it", async (t) => {
    const s = await setup(t);
    refused(() => s.fromHook({ turn: "start", error: "transient" }), "bad_request", /turn: end/);
    refused(() => s.fromHook({ host_error: "server_error" }), "bad_request", /turn: end/);
    refused(() => s.fromHook({ turn: "end", error: 3 }), "bad_request", /observed\.error/);
    refused(() => s.fromHook({ turn: "end", host_error: 3 }), "bad_request", /host_error/);
    refused(() => s.fromHook({ host_status: "idle" }), "not_allowed", /observed\.host_status/);
    refused(() => s.fromHook({ host_state: "idle" }), "not_allowed", /observed\.host_state/);
    // An adapter's follows the same shape: an error only with the end of a turn.
    refused(() => s.fromAdapter("idle", { error: "transient" }), "bad_request", /turn: end/);
    refused(() => s.fromAdapter("idle", { turn: "end", error: 3 }), "bad_request", /error/);
  });

  // Fails if a turn only the adapter sees the end of (a host run a process per batch) is taken for
  // done when an error ended it, or the seat stays blocked once a later turn began or ended well.
  it("an adapter's turn end: blocked on its error, until a later turn", async (t) => {
    const s = await setup(t);
    const idle = { host_state: "idle" };
    s.fromAdapter("busy", { host_state: "working" });
    s.fromAdapter("idle", { ...idle, turn: "end", error: "quota" });
    assert.equal(s.state(), "blocked");
    assert.equal(view(s)?.hostError, true);
    assert.equal(s.states.deliveryState("default", "dev"), "idle", "it takes a new turn");
    s.advance(5);
    s.fromAdapter("idle", idle);
    assert.equal(s.state(), "blocked", "the same state again clears nothing");
    s.advance(5);
    s.fromAdapter("busy", { host_state: "working" });
    assert.equal(s.state(), "working");
    s.advance(5);
    s.fromAdapter("idle", { ...idle, turn: "end" });
    assert.equal(s.state(), "idle");
    // A turn that ended well clears the error before it, also when its start was not seen.
    s.advance(5);
    s.fromAdapter("idle", { ...idle, turn: "end", error: "transient" });
    assert.equal(s.state(), "blocked");
    s.advance(5);
    s.fromAdapter("idle", { ...idle, turn: "end" });
    assert.equal(s.state(), "idle");
  });

  // Fails if a report of the turn's end alone, as an external adapter sends it, is read as the
  // host giving no status.
  it("an adapter's turn end in a report of its own keeps the status", async (t) => {
    const s = await setup(t);
    s.fromAdapter("idle", { host_state: "idle" });
    s.advance(5);
    s.report(s.adapter, {
      seq: 1_000_100,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { turn: "end", error: "account" },
    });
    assert.equal(s.state(), "blocked");
    s.report(s.adapter, {
      seq: 1_000_101,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { turn: "end" },
    });
    assert.equal(s.state(), "idle");
  });

  // Fails if a field the seat's own connection reports that this process does not know refuses
  // the report, losing the turn's end in it (4.14, #326): the field is dropped, the end taken;
  // retry_at (4.16) likewise taken, not used yet.
  it("an unknown field is dropped: the turn's end in the same report is taken", async (t) => {
    const s = await setup(t);
    s.fromAdapter("busy");
    s.fromHook({ turn: "start" });
    assert.doesNotThrow(() =>
      s.fromHook({ turn: "end", background_tasks: 0, some_later_field: { x: 1 } }),
    );
    s.fromAdapter("idle");
    assert.equal(s.state(), "idle");
    s.fromHook({ turn: "end", error: "quota", retry_at: 2_000_000 });
    assert.equal(s.state(), "blocked", "the host error taken, retry_at with it");
  });

  // Fails if a seat's own raw observations do not reach its signals (a question, its call's end),
  // rate_limits are not kept under the account the instance runs in, a question that is not one
  // refuses the report (losing the turn's end with it), or the report's waiting_for is cleared by
  // a report of signals alone.
  it("signals from the seat's own reports (4.7, 4.14)", async (t) => {
    const signals = new Signals({ home: null });
    const s = await setup(t, {
      signals,
      accountRefOf: (host, env) =>
        host === "claude-code" && env["CLAUDE_CONFIG_DIR"] === "/a" ? "REF" : null,
    });
    s.w.store.identities.setHost(s.instance.seq, { hostEnv: { CLAUDE_CONFIG_DIR: "/a" } });
    s.fromAdapter("waiting");
    s.fromHook({}, { waiting_for: "approval of a shell command" });
    s.fromHook({ question: { kind: "permission", tool: "Bash", tool_use_id: null, text: "ls" } });
    assert.equal(signals.view(s.instance.seq, null).question?.text, "ls");
    assert.equal(s.states.view("default", "dev")?.waitingFor, "approval of a shell command");
    s.fromHook({ tool_done: "toolu_7" });
    assert.equal(signals.view(s.instance.seq, null).question, null);
    s.fromHook({ rate_limits: { five_hour: { used_percentage: 90 } } });
    assert.equal(signals.view(null, "REF").quota_level, "near");
    s.fromAdapter("busy");
    s.fromHook({ turn: "start" });
    s.fromHook({ turn: "end", background_tasks: 0, question: { kind: 7 } });
    s.fromAdapter("idle");
    assert.equal(s.state(), "idle", "the turn's end taken, the question dropped");
  });

  // Fails if an adapter's report with waiting (4.14, not used in the first version) is refused,
  // whatever its value, or its host_status is not taken with it: a report refused whole loses
  // what else it says, a turn's end with it.
  it("an adapter's waiting: checked and dropped, the report taken", async (t) => {
    const s = await setup(t);
    s.fromAdapter("busy", { host_state: "working" });
    s.fromAdapter("waiting", { waiting: "permission" }, { waiting_for: "approval of write" });
    assert.equal(s.state(), "blocked", "its host_status taken");
    assert.equal(s.states.view("default", "dev")?.waitingFor, "approval of write");
    s.fromAdapter("idle", { host_state: "idle", waiting: "later" });
    assert.equal(s.state(), "idle", "a value not its own: unknown, the report taken");
    assert.equal(waitingOf("question"), "question");
    assert.equal(waitingOf("later"), "unknown");
    assert.equal(waitingOf(undefined), null);
  });

  // Fails if an adapter's signals for an instance it holds do not reach its signals (a question
  // only the adapter sees, as dsh's approvals; its clearing; the context it computes), a report
  // of signals alone takes the host's status away, a field only a seat's own connection reports
  // is taken from an adapter, or a field this process does not know refuses the report.
  it("signals from the adapter's reports (4.14)", async (t) => {
    const signals = new Signals({ home: null });
    const s = await setup(t, { signals });
    s.fromAdapter("busy", { host_state: "working" });
    const signalsOnly = (observed: Record<string, unknown>) =>
      s.report(s.adapter, {
        seq: Date.now(),
        line: "default",
        seat: "dev",
        instance: s.instance.instance,
        observed,
      });
    signalsOnly({
      question: { kind: "permission", tool: "write", tool_use_id: "c1", text: null, options: null },
    });
    assert.equal(signals.view(s.instance.seq, null).question?.tool, "write");
    assert.equal(s.state(), "working", "a report of signals alone keeps the host's status");
    signalsOnly({ tool_done: "c1" });
    assert.equal(signals.view(s.instance.seq, null).question, null);
    signalsOnly({ question: { kind: "permission", tool: "write", tool_use_id: null } });
    signalsOnly({ question: null });
    assert.equal(signals.view(s.instance.seq, null).question, null);
    signalsOnly({ context_window: { used_percentage: 25, context_window_size: 200_000 } });
    assert.equal(signals.view(s.instance.seq, null).context?.state, "known");
    // An older report of the adapter's is dropped, signals and all (4.11, 4.14).
    // Below the test clock's now (a seq ahead of now is cut to it, 4.11).
    const at = 900_000;
    s.report(s.adapter, {
      seq: at,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { question: null },
    });
    s.report(s.adapter, {
      seq: at - 1,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { question: { kind: "permission", tool: "old", tool_use_id: null } },
    });
    assert.equal(signals.view(s.instance.seq, null).question, null, "the older question dropped");
    s.report(s.adapter, {
      seq: at - 1,
      line: "default",
      seat: "dev",
      instance: s.instance.instance,
      observed: { host_status: "idle", host_state: "idle" },
    });
    assert.equal(s.state(), "working", "an older status dropped after newer signals");
    signalsOnly({ something_new: 1 });
    assert.throws(
      () => signalsOnly({ rate_limits: { five_hour: { used_percentage: 90 } } }),
      (e: unknown) => (e as { code?: string }).code === "not_allowed",
    );
  });

  // Fails if an instance that ends is not told to the instance-ended listeners (the signals drop
  // its question and the marker with it), or one already ended is told again.
  it("an instance ended is told once (onInstanceEnded)", async (t) => {
    const s = await setup(t);
    const ended: number[] = [];
    s.w.store.identities.onInstanceEnded((seq) => ended.push(seq));
    s.w.store.identities.endInstance(s.instance.seq);
    s.w.store.identities.endInstance(s.instance.seq);
    assert.deepEqual(ended, [s.instance.seq]);
  });

  // Fails if deliveries do not follow 4.16: a now delivery put into the turn the error ended is
  // unconfirmed (likely not handled); others count the error's end as idle; what is handed
  // while blocked on it counts as handed while idle (the next turn finishes it).
  it("deliveries: a now one in the failed turn is unconfirmed; the rest as at idle", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("busy");
    const now = await pushed(s.w, { busy: true, mode: "now" });
    const turn = await pushed(s.w, { busy: true, mode: "turn" });
    s.fromHook({ turn: "end", background_tasks: 0, error: "transient" });
    s.fromAdapter("idle");
    assert.equal(s.w.store.messaging.delivery(now, "dev")?.stage, "unconfirmed");
    assert.ok(!finished(s.w, turn), "the turn it was pushed into ended: not its turn");
    // Handed while blocked on the error: as at idle (the push path's busy flag is false). The
    // next turn, seen by the adapter alone (no hook turn start), finishes both.
    const later = await pushed(s.w, { busy: false, mode: "turn" });
    s.fromAdapter("busy");
    assert.equal(s.state(), "working");
    assert.ok(finished(s.w, turn), "idle (the error's end), then busy");
    assert.ok(finished(s.w, later));
    // A normal end does not touch a now delivery's confirmation that way.
    const n = await setup(t);
    n.fromAdapter("busy");
    const ok2 = await pushed(n.w, { busy: true, mode: "now" });
    n.fromHook({ turn: "end", background_tasks: 0 });
    n.fromAdapter("idle");
    assert.ok(finished(n.w, ok2));
  });
});

describe("a turn a host error ended: the order of reports (4.11, 4.16)", () => {
  /** Reports with the seqs a test gives, to set up the order they were observed in. */
  function ordered(s: Awaited<ReturnType<typeof setup>>) {
    return {
      adapterAt: (
        seq: number,
        hostStatus: string,
        extra: Record<string, unknown> = {},
        params = {},
      ) =>
        s.report(s.adapter, {
          seq,
          line: "default",
          seat: "dev",
          instance: s.instance.instance,
          observed: { host_status: hostStatus, ...extra },
          ...params,
        }),
      hookAt: (seq: number, observed: Record<string, unknown>) =>
        s.report(s.own, { seq, observed }),
      history: () =>
        s.w.store
          .events()
          .filter((e) => e.type === "state")
          .map((e) => e.reason),
    };
  }
  const flagged = (s: Awaited<ReturnType<typeof setup>>) =>
    s.states.view("default", "dev")?.hostError === true;

  // Fails if, after a background session stopped on a host error (the hook's StopFailure), the
  // hook's turn start (newer than the adapter's last report, which says idle + blocked until
  // its next poll) lets the seat pass through idle: a wait for idle would return as the new
  // turn starts.
  it("the hook's turn start after the error: working at once, never idle in between", async (t) => {
    const s = await setup(t);
    const o = ordered(s);
    o.adapterAt(5000, "busy", { host_state: "working" });
    o.hookAt(5005, { turn: "end", background_tasks: 0, error: "transient" });
    o.adapterAt(5010, "idle", { host_state: "blocked" });
    assert.equal(s.state(), "blocked");
    o.hookAt(5020, { turn: "start" });
    assert.equal(s.state(), "working", "the adapter's idle + blocked is from before the turn");
    o.adapterAt(5030, "busy", { host_state: "working" });
    o.hookAt(5040, { turn: "end", background_tasks: 0 });
    o.adapterAt(5050, "idle", { host_state: "idle" });
    assert.equal(s.state(), "idle");
    assert.deepEqual(o.history(), ["working", "blocked", "working", "idle"]);
  });

  // Fails if the hook's turn start still counts as a turn in progress once the hook has said that
  // turn ended (with an error): the seat must be blocked then, not working.
  it("the hook's turn start, then its error end: blocked, not working", async (t) => {
    const s = await setup(t);
    const o = ordered(s);
    o.adapterAt(1000, "busy");
    o.hookAt(2000, { turn: "start" });
    assert.equal(s.state(), "working");
    o.hookAt(3000, { turn: "end", background_tasks: 0, error: "transient" });
    assert.equal(s.state(), "blocked");
    assert.equal(s.states.isIdle("default", "dev"), true);
  });

  // Fails if an adapter report older than the error, arriving after it, clears it: a busy
  // observed before the turn ended, or a waiting observed before the error.
  it("only a report newer than the error clears it", async (t) => {
    const s = await setup(t);
    const o = ordered(s);
    o.adapterAt(5000, "busy");
    o.hookAt(5020, { turn: "end", background_tasks: 0, error: "transient" });
    o.adapterAt(5010, "busy");
    assert.equal(s.state(), "blocked", "a busy observed before the error");
    assert.ok(flagged(s));
    o.adapterAt(5015, "waiting", {}, { waiting_for: "permission prompt" });
    o.adapterAt(5016, "idle");
    assert.equal(s.state(), "blocked", "a waiting observed before the error does not clear it");
    assert.ok(flagged(s));
    o.adapterAt(5030, "busy");
    assert.equal(s.state(), "working", "a busy observed after it: a new turn");
    assert.ok(!flagged(s));
  });

  // Fails if the hook's turn start alone (no adapter report since) does not clear the error, or
  // a newer turn end without an error (a whole turn between two polls, its start not reported)
  // does not.
  it("cleared by the hook alone: a newer turn start, or a newer normal turn end", async (t) => {
    const s = await setup(t);
    const o = ordered(s);
    o.adapterAt(5000, "idle");
    o.hookAt(5010, { turn: "end", background_tasks: 0, error: "transient" });
    assert.ok(flagged(s));
    o.hookAt(5020, { turn: "start" });
    assert.equal(s.state(), "working");
    assert.ok(!flagged(s) && s.states.view("default", "dev")?.hostError === false);
    const e = await setup(t);
    const p = ordered(e);
    p.adapterAt(5000, "idle");
    p.hookAt(5010, { turn: "end", background_tasks: 0, error: "transient" });
    p.hookAt(5030, { turn: "end", background_tasks: 0 });
    p.adapterAt(5040, "idle");
    assert.equal(e.state(), "idle", "a normal end after the error: a turn happened");
  });

  // Fails if an idle + blocked observed before the hook's latest turn start (arriving late) sets
  // the error again.
  it("an idle + blocked from before the hook's turn start does not set it again", async (t) => {
    const s = await setup(t);
    const o = ordered(s);
    o.adapterAt(5000, "busy", { host_state: "working" });
    o.hookAt(5020, { turn: "start" });
    o.adapterAt(5010, "idle", { host_state: "blocked" });
    assert.equal(s.w.store.identities.instance(s.instance.seq)?.hostError, null, "not set again");
    assert.equal(s.state(), "working");
  });

  // Fails if the error is lost when the local process restarts: an interactive session with the
  // hook would then be taken for idle at its adapter's next report (4.16 keeps it).
  it("kept across a restart", async (t) => {
    const s = await setup(t);
    const o = ordered(s);
    o.adapterAt(5000, "idle");
    o.hookAt(5010, { turn: "end", background_tasks: 0, error: "quota" });
    assert.equal(s.state(), "blocked");
    assert.deepEqual(s.w.store.identities.instance(s.instance.seq)?.hostError, {
      at: 5010,
      error: "quota",
    });
    // A new States on the same store: the local process started again.
    const again = new States({
      store: s.w.store,
      declarations: new AdapterDeclarations(),
      now: () => 1_000_000,
    });
    t.after(() => again.stop());
    assert.equal(again.view("default", "dev")?.state, "unknown", "until the adapter reports");
    assert.equal(
      again.view("default", "dev")?.attention,
      null,
      "and no reason for a state not known",
    );
    const handler = again.handlers()[0]?.[1] as (ctx: RequestContext) => unknown;
    handler({
      conn: {} as Conn,
      caller: s.adapter,
      request: {
        id: "r",
        op: "seat.report",
        frame: {
          seq: 6000,
          line: "default",
          seat: "dev",
          instance: s.instance.instance,
          observed: { host_status: "idle" },
        },
      },
    });
    assert.equal(again.view("default", "dev")?.state, "blocked");
    assert.equal(again.view("default", "dev")?.attention?.reason, "quota");
    // Cleared, it is cleared in the store too.
    o.hookAt(7000, { turn: "start" });
    assert.equal(s.w.store.identities.instance(s.instance.seq)?.hostError, null);
  });

  // A now delivery handed while the seat was idle started that turn rather than being put into a
  // running one: the error that ends the turn leaves it as any turn end would. (It has its turn
  // start by then, so markNowUnconfirmed's handed_busy condition is a second guard here.)
  it("a now delivery handed at idle is not unconfirmed by the error", async (t) => {
    const s = await setup(t);
    s.fromHook({ turn: "end", background_tasks: 0 });
    s.fromAdapter("idle");
    const id = await pushed(s.w, { busy: false, mode: "now" });
    s.fromAdapter("busy");
    s.fromHook({ turn: "end", background_tasks: 0, error: "transient" });
    s.fromAdapter("idle");
    assert.notEqual(s.w.store.messaging.delivery(id, "dev")?.stage, "unconfirmed");
  });
});
