import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import type { Caller } from "@batolin/protocol/wire.ts";
import { AdapterDeclarations } from "../src/local/adapter-declarations.ts";
import type { Conn, RequestContext } from "../src/local/connections.ts";
import {
  BLOCKED_AFTER_PUSH_MS,
  IDLE_SETTLE_MS,
  type SeatState,
  States,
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
  options: { declared?: string | null; launched?: boolean } = {},
) {
  const w = await world(t);
  const instance = w.store.identities.newInstance("default", "dev", "operator", CC, {
    host: "claude-code",
    sessionId: "s1",
    hostPid: null,
    hostStart: null,
  });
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
  const declarations = new AdapterDeclarations();
  declarations.record(
    testDeclaration("claude-code", {
      permission_modes: ["auto", "bypassPermissions"],
      skip_permission_modes: ["bypassPermissions"],
    }),
  );
  const states = new States({
    store: w.store,
    declarations,
    declaredPermissionMode: () => options.declared ?? null,
    now: () => clock,
  });
  t.after(() => states.stop());
  const handler = states.handlers()[0]?.[1] as (ctx: RequestContext) => unknown;
  const adapter: Caller = { kind: "adapter", host: "claude-code" };
  const own: Caller = { kind: "seat", line: "default", name: "dev", instance: instance.instance };
  const report = (caller: Caller, frame: Record<string, unknown>) =>
    handler({ conn: {} as Conn, caller, request: { id: "r", op: "seat.report", frame } });
  let seq = 1_000;
  const fromAdapter = (hostStatus: string, extra: Record<string, unknown> = {}) =>
    report(adapter, {
      seq: ++seq,
      line: "default",
      seat: "dev",
      instance: instance.instance,
      observed: { host_status: hostStatus, ...extra },
    });
  const fromHook = (observed: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    report(own, { seq: ++seq, observed, ...extra });
  const state = () => states.view("default", "dev")?.state as SeatState;
  const advance = (ms: number) => {
    clock += ms;
  };
  return { w, states, instance, report, fromAdapter, fromHook, state, adapter, own, advance };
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
    refused(() => s.fromAdapter("idle", { turn: "start" }), "not_allowed", /observed\.turn/);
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
    w.store.identities.newInstance("default", "dev", "operator", CC, {
      host: "claude-code",
      sessionId: "s1",
      hostPid: null,
      hostStart: null,
    });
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
    w.store.identities.newInstance(
      "default",
      "dev",
      "operator",
      { push: ["now", "turn"], take: ["passive"], confirms: true },
      { host: "claude-code", sessionId: "s1", hostPid: null, hostStart: null },
    );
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
