import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import type { LauncherView } from "../src/launcher/view.ts";
import { AdapterDeclarations } from "../src/local/adapter-declarations.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import type { Conn, RequestContext, Stream, Written } from "../src/local/connections.ts";
import { Delivery } from "../src/local/delivery.ts";
import { notice } from "../src/local/format.ts";
import { DEFAULT_RULES_SOURCE } from "../src/local/messages.ts";
import { fileParts, openFileStores } from "../src/local/process.ts";
import { Queries } from "../src/local/queries.ts";
import type { SeatSignals } from "../src/local/signals.ts";
import { States } from "../src/local/states.ts";
import {
  type SeatNotice,
  SIGNALS_EVENT_MS,
  STATUS_HISTORY_MAX,
  STATUS_HISTORY_MS,
  Status,
  type StatusOptions,
  signalsMoved,
} from "../src/local/status.ts";
import type { Store } from "../src/local/store/store.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  testDeclaration,
  until,
} from "./helpers.ts";
import { code, GH, ok, world } from "./world.ts";

assertNotRoot();

// The state objects (4.7, 4.14 "状态对象") and the requests that read them: status.get,
// status.follow, seat.wait; the `$sys.seat` notices (4.6, 4.7).

const raw = (store: Store) => (store as unknown as { db: DatabaseSync }).db;
type W = Awaited<ReturnType<typeof world>>;

/** The state object of `name`, as status.get gives it. */
async function get(conn: RawConn, name: string): Promise<Record<string, unknown>> {
  const list = ok(await conn.request("status.get", { seat: name })) as unknown as Record<
    string,
    unknown
  >[];
  assert.equal(list.length, 1);
  return list[0] as Record<string, unknown>;
}

/** Waits until `name`'s state is `state`. */
async function stateIs(conn: RawConn, name: string, state: string): Promise<void> {
  await until(async () => (await get(conn, name))["state"] === state, 3000);
}

let seq = 1_000_000;
/** A harness (no host session) reporting its own state. */
const report = (conn: RawConn, state: string, extra: Record<string, unknown> = {}) =>
  conn.request("seat.report", { seq: ++seq, state, ...extra });

/** The `$sys.seat` notices queued for `seat`, their bodies in order. */
const notices = (w: W, seat: string, of: string) =>
  w.store.messaging
    .queueOf("default", seat, ["queued", "handed"])
    .map((d) => w.store.getMessage(d.messageId))
    .filter((m) => m?.subject === `$sys.seat.${of}`)
    .map((m) => m?.body);

/** A seat.wait under way: its reply, and whether it has come. */
function waiting(conn: RawConn, params: Record<string, unknown>) {
  let done = false;
  const reply = conn.request("seat.wait", { seat: "bot", ...params }).then((r) => {
    done = true;
    return r;
  });
  return { reply, done: () => done };
}

/** Lets the local process handle what is in flight. */
const settle = () => new Promise((r) => setTimeout(r, 50));

/** A delivery to bot handed over on the push path, as the push path will record it. */
function pushed(w: W, id: string, mode: string, busy: boolean): void {
  raw(w.store)
    .prepare(
      `UPDATE deliveries SET stage = 'handed', mode_used = ?, awaits_ack = 0, turn_seen = 0,
         handed_at = ?, handed_busy = ? WHERE message_id = ? AND seat = 'bot'`,
    )
    .run(mode, new Date().toISOString(), busy ? 1 : 0, id);
}

describe("the state object (4.14)", () => {
  // Fails if a field of the state object is missing or does not come from its source: the
  // instance, the reported state and when it was last reported, the counts, waiting_for only
  // while blocked.
  it("a seat's fields", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    ok(await report(bot, "working"));
    for (const body of ["a", "b"]) {
      ok(await orch.request("msg.publish", { subject: "seat.bot", body }));
    }
    const first = w.store.messaging.queueOf("default", "bot", ["queued"])[0];
    raw(w.store)
      .prepare("UPDATE deliveries SET stage = 'unconfirmed' WHERE message_id = ?")
      .run(first?.messageId as string);
    const o = await get(op, "bot");
    const instance = w.store.identities.seat("default", "bot")?.instance;
    assert.deepEqual(
      { ...o, since: typeof o["since"], last_active: typeof o["last_active"] },
      {
        line: "default",
        seat: "bot",
        state: "working",
        since: "string",
        instance: instance?.instance,
        host: null,
        session_id: null,
        last_active: "string",
        capabilities: instance?.capabilities,
        undelivered: 1,
        unconfirmed: 1,
        usage: [],
        closed: null,
        user: null,
        waiting_for: null,
        attention: null,
        same_name: [],
        name_mismatch: null,
        follows_name: null,
        reply_blocked: null,
        batches_full: null,
        host_note: null,
        failed_deliveries: 0,
        title: null,
        about: null,
        title_by: null,
        about_by: null,
        launcher: null,
        open: null,
        // An operator's only (4.14): no host session here, so none is known.
        session_name: null,
        account: null,
        attach: null,
        asks: null,
        mode: null,
        push_off: null,
        opened_to: [],
        // No account taken in that the instance runs in (4.13).
        account_ref: null,
        account_label: null,
        // Nothing read yet (4.7): each unknown, never 0.
        signals: {
          question: null,
          context: { state: "unknown", reason: "not_read" },
          background: { state: "unknown", reason: "not_read" },
          quota_level: "unknown",
        },
      },
    );
    ok(await report(bot, "blocked", { waiting_for: "approval of a command" }));
    await until(async () => (await get(op, "bot"))["waiting_for"] === "approval of a command");
    ok(await report(bot, "working", { waiting_for: "approval of a command" }));
    await stateIs(op, "bot", "working");
    assert.equal((await get(op, "bot"))["waiting_for"], null, "only while blocked");
  });

  // Fails if a seat without a host session is taken for running once its last connection is
  // gone (or still waits for something then), or a seat with no instance is anything but
  // stopped.
  it("stopped without a live instance", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    ok(await report(bot, "blocked", { waiting_for: "a prompt" }));
    await stateIs(op, "bot", "blocked");
    bot.close();
    await stateIs(op, "bot", "stopped");
    assert.equal((await get(op, "bot"))["waiting_for"], null, "stopped waits for nothing");
    raw(w.store).prepare("UPDATE seats SET instance_seq = NULL WHERE name = 'bot'").run();
    assert.equal((await get(op, "bot"))["state"], "stopped");
  });

  // Fails if status.get without a seat leaves out a seat or a source of the caller's line, a
  // name that is neither is not not_found, or an adapter may read states.
  it("status.get: one, or every seat and source of the line", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const op = await w.open();
    await w.seat("orch");
    await w.seat("bot");
    w.store.identities.issueCredential("source", "default", "gh");
    const all = ok(await op.request("status.get")) as unknown as Record<string, unknown>[];
    assert.deepEqual(
      all.map((o) => [o["seat"], o["state"]]),
      [
        ["bot", "unknown"],
        ["orch", "unknown"],
        ["gh", "disconnected"],
      ],
    );
    assert.equal(code(await op.request("status.get", { seat: "nobody" })), "not_found");
    assert.equal(code(await op.request("status.get", { seat: "Not A Name" })), "bad_request");
    const adapter = await w.open({
      client: { kind: "adapter" },
      adapter: testDeclaration("claude-code"),
    });
    assert.equal(code(await adapter.request("status.get")), "not_allowed");
  });
});

describe("a source's state (4.14)", () => {
  // Fails if a source is not connected exactly while a connection is identified by its
  // credential, since does not move with it, or the run log misses either change.
  it("connected and disconnected, with since and the run log", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const op = await w.open();
    w.store.identities.issueCredential("source", "default", "gh");
    const before = await get(op, "gh");
    assert.deepEqual(Object.keys(before).sort(), ["line", "seat", "since", "state", "usage"]);
    assert.equal(before["state"], "disconnected");
    await new Promise((r) => setTimeout(r, 20));
    const gh = await w.source("gh");
    await stateIs(op, "gh", "connected");
    const connected = await get(op, "gh");
    assert.ok(String(connected["since"]) > String(before["since"]), "since it connected");
    gh.close();
    await stateIs(op, "gh", "disconnected");
    const events = w.store.events().filter((e) => e.type === "state" && e.seat === "gh");
    assert.deepEqual(
      events.map((e) => e.reason),
      ["connected", "disconnected"],
    );
    assert.equal(events[0]?.ts, connected["since"], "logged when it happened");
  });

  // Fails if a source found connected the first time it is looked at is taken to have been
  // connected since the start (only disconnected is known to hold from the start).
  it("connected later: since then", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const op = await w.open();
    w.store.identities.issueCredential("source", "default", "gh");
    await new Promise((r) => setTimeout(r, 20));
    const before = new Date().toISOString();
    await w.source("gh");
    await stateIs(op, "gh", "connected");
    assert.ok(String((await get(op, "gh"))["since"]) >= before);
  });

  // Fails if seat.wait takes a seat's state, or `after`, for a source; or a seat may subscribe
  // to a $sys.seat subject named after a source.
  it("seat.wait and $sys.seat for a source", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const op = await w.open();
    const orch = await w.seat("orch");
    w.store.identities.issueCredential("source", "default", "gh");
    assert.equal(
      code(await op.request("seat.wait", { seat: "gh", until: ["working"] })),
      "bad_request",
    );
    assert.equal(
      code(
        await op.request("seat.wait", {
          seat: "gh",
          until: ["connected"],
          after: "01J0000000000000000000000A",
        }),
      ),
      "bad_request",
    );
    assert.equal(code(await orch.request("sub.add", { subject: "$sys.seat.gh" })), "not_allowed");
    const waiting = op.request("seat.wait", { seat: "gh", until: ["connected"] });
    await w.source("gh");
    assert.equal(ok(await waiting)["state"], "connected");
  });
});

describe("status.follow (4.14)", () => {
  // Fails if the stream does not start with the current object, misses a change of state,
  // waiting_for or capabilities, or sends one for a change of a count alone.
  it("the current object, then its changes", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    const opened = await op.request("status.follow", { seats: ["bot"] });
    assert.equal(opened["ok"], true);
    const stream = opened["id"];
    const next = async () =>
      (await op.next((f) => f["stream"] === stream && f["event"] === "state"))["status"] as Record<
        string,
        unknown
      >;
    assert.equal((await next())["state"], "unknown");
    ok(await report(bot, "working"));
    assert.equal((await next())["state"], "working");
    ok(await report(bot, "blocked", { waiting_for: "a prompt" }));
    assert.equal((await next())["waiting_for"], "a prompt");
    ok(await report(bot, "blocked", { waiting_for: "another prompt" }));
    assert.equal((await next())["waiting_for"], "another prompt");
    ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }));
    ok(
      await report(bot, "blocked", {
        waiting_for: "another prompt",
        capabilities: { take: ["passive"], confirms: false },
      }),
    );
    const caps = await next();
    assert.deepEqual(caps["capabilities"], { push: [], take: ["passive"], confirms: false });
    assert.equal(caps["undelivered"], 1, "the count is current when an event goes out");
    assert.equal(op.pendingFrames(), 0, "the publish alone sent nothing");
    assert.equal(code(await op.request("status.follow", { seats: [] })), "bad_request");
    assert.equal(code(await op.request("status.follow", { seats: ["nobody"] })), "not_found");
  });

  // Fails if, after events were lost, the current objects are not sent again.
  it("after lost, the current objects again", async (t) => {
    const w = await world(t);
    await w.seat("bot");
    const status = w.local.status as Status;
    const handler = status.streams()[0]?.[1];
    const sent: Record<string, unknown>[] = [];
    let lost: (() => void) | null = null;
    const stream = {
      closed: false,
      emit: (_event: string, fields: Record<string, unknown>) => sent.push(fields),
      onClose: () => {},
      onLost: (h: () => void) => {
        lost = h;
      },
    } as unknown as Stream;
    const ctx = {
      conn: {} as Conn,
      caller: { kind: "operator", line: "default" },
      request: { id: "f", op: "status.follow", frame: { seats: ["bot"] } },
    } as unknown as RequestContext;
    await handler?.open(ctx, stream);
    assert.equal(sent.length, 1);
    (lost as unknown as () => void)();
    await until(() => sent.length === 2);
  });
});

/** A Status whose declared seats the test sets, and a whole-line follow on a fake stream. */
async function lineFollow(
  t: TestContext,
  remote?: StatusOptions["remote"],
  over: Partial<StatusOptions> = {},
) {
  const w = await world(t, { version: 1, sources: GH });
  let declared: string[] = [];
  const status = new Status({
    store: w.store,
    states: w.local.states as States,
    live: async () => true,
    connected: () => false,
    launcher: () => null,
    declared: () => declared,
    declaredLines: () => ["default"],
    ...(remote === undefined ? {} : { remote }),
    ...over,
  });
  t.after(() => status.stop());
  const sent: { event: string; fields: Record<string, unknown> }[] = [];
  let lost: (() => void) | null = null;
  let close: (() => void) | null = null;
  const stream = {
    closed: false,
    emit: (event: string, fields: Record<string, unknown>) => sent.push({ event, fields }),
    onClose: (h: () => void) => {
      close = h;
    },
    onLost: (h: () => void) => {
      lost = h;
    },
  } as unknown as Stream & { closed: boolean };
  const open = (seats?: string[]) =>
    status.streams()[0]?.[1].open(
      {
        conn: {} as Conn,
        caller: { kind: "operator", line: "default" },
        request: { id: "f", op: "status.follow", frame: seats === undefined ? {} : { seats } },
      } as unknown as RequestContext,
      stream,
    );
  /** The events so far, as `state:<name>`, `gone:<name>:<reason>` and `synced`. */
  const seen = () =>
    sent.map(({ event, fields }) =>
      event === "state"
        ? `state:${(fields["status"] as Record<string, unknown>)["seat"]}`
        : event === "gone"
          ? `gone:${fields["seat"]}:${fields["reason"]}`
          : event,
    );
  return {
    w,
    status,
    open,
    seen,
    sent,
    declare: (names: string[]) => {
      declared = names;
      status.launcherPlanned();
    },
    lose: () => (lost as unknown as () => void)(),
    close: () => {
      stream.closed = true;
      (close as unknown as () => void)();
    },
  };
}

describe("events for signals alone (4.14)", () => {
  const known = { source: "test", observed_at: "2026-12-25T00:00:00.000Z" };
  const used = (used_percent: number) => ({
    context: { state: "known" as const, used_percent, window_tokens: 200_000, ...known },
  });
  const tasks = (shell: number, subagent: number) => ({
    background: {
      ...{ state: "known" as const, count: shell + subagent, ...known },
      by_type: { shell, subagent, other: 0 },
    },
  });
  const unread = { state: "unknown" as const, reason: "not_read" };
  const base: SeatSignals = {
    question: null,
    ...{ context: unread, background: unread, quota_level: "ok" },
  };
  const question = {
    question: {
      ...{ kind: "permission" as const, tool: "Bash", text: null, options: null },
      since: "2026-12-25T00:00:00.000Z",
    },
  };

  // Fails if a threshold is off, one way only, or not finer from 80 % on; a fraction makes 5
  // points less than 5; the kinds of background tasks do not count when their number stays; or
  // the time something was read, or why it is unknown, counts.
  it("what counts as a change", () => {
    const later = { ...known, observed_at: "2026-12-25T01:00:00.000Z" };
    const cases: [Partial<SeatSignals>, Partial<SeatSignals>, "now" | "later" | null][] = [
      [used(40), used(44.9), null],
      [used(40), used(45), "later"],
      [used(42.1), used(47.1), "later"],
      [used(45), used(40), "later"],
      [used(78), used(79.9), null],
      [used(79), used(80), "later"],
      [used(80), used(79), "later"],
      [used(90), used(90.9), null],
      [used(90), used(91), "later"],
      [{}, used(1), "later"],
      [used(1), {}, "later"],
      [{}, { context: { state: "unknown", reason: "not_valid" } }, null],
      [
        {},
        {
          context: {
            state: "unknown",
            reason: "no_window_size",
            used_tokens: 148_000,
            source: "transcript",
            observed_at: "2026-12-18T10:00:00.000Z",
          },
        },
        "later",
      ],
      [
        {
          context: {
            state: "unknown",
            reason: "no_window_size",
            used_tokens: 148_000,
            source: "transcript",
            observed_at: "2026-12-18T10:00:00.000Z",
          },
        },
        {
          context: {
            state: "unknown",
            reason: "no_window_size",
            used_tokens: 151_500,
            source: "transcript",
            observed_at: "2026-12-18T10:01:00.000Z",
          },
        },
        null,
      ],
      [
        {
          context: {
            state: "unknown",
            reason: "no_window_size",
            used_tokens: 148_000,
            source: "transcript",
            observed_at: "2026-12-18T10:00:00.000Z",
          },
        },
        {
          context: {
            state: "unknown",
            reason: "no_window_size",
            used_tokens: 153_000,
            source: "transcript",
            observed_at: "2026-12-18T10:01:00.000Z",
          },
        },
        "later",
      ],
      [
        {
          context: {
            state: "unknown",
            reason: "no_window_size",
            used_tokens: 153_000,
            source: "transcript",
            observed_at: "2026-12-18T10:00:00.000Z",
          },
        },
        {
          context: {
            state: "unknown",
            reason: "no_window_size",
            used_tokens: 148_000,
            source: "transcript",
            observed_at: "2026-12-18T10:01:00.000Z",
          },
        },
        "later",
      ],
      [
        {
          context: {
            state: "unknown",
            reason: "no_window_size",
            used_tokens: 148_000,
            source: "transcript",
            observed_at: "2026-12-18T10:00:00.000Z",
          },
        },
        {},
        "later",
      ],
      [used(40), { context: { ...used(40).context, window_tokens: 1_000_000 } }, "later"],
      [{}, tasks(0, 0), "later"],
      [tasks(1, 0), tasks(2, 0), "later"],
      [tasks(1, 0), tasks(0, 1), "later"],
      [tasks(1, 0), { background: { ...tasks(1, 0).background, ...later } }, null],
      [used(40), { context: { ...used(40).context, ...later } }, null],
      [{}, question, "now"],
      [question, {}, "now"],
      [used(40), { ...used(60), quota_level: "at" }, "now"],
    ];
    for (const [was, now, want] of cases) {
      const said = `${JSON.stringify(was)} then ${JSON.stringify(now)}`;
      assert.equal(signalsMoved({ ...base, ...was }, { ...base, ...now }), want, said);
    }
  });

  /** A follow of the line's seat dev, whose signals the test sets, on a clock it moves. */
  async function following(t: TestContext) {
    let signals = base;
    let view: LauncherView | null = null;
    const reports: SeatSignals[] = [];
    const notices: SeatNotice[] = [];
    const f = await lineFollow(t, undefined, {
      signalsOf: () => signals,
      launcher: () => view,
      changed: (o) => reports.push((o as { signals: SeatSignals }).signals),
      notify: (n) => notices.push(n),
    });
    f.declare(["dev"]);
    await f.open();
    const settled = async () => {
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    };
    await settled();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    reports.length = 0;
    const percent = (s: SeatSignals) => (s.context.state === "known" ? s.context.used_percent : -1);
    const from = f.sent.length;
    return {
      ...f,
      notices,
      set: async (s: Partial<SeatSignals>) => {
        signals = { ...signals, ...s };
        f.status.signalsChanged("default", "dev");
        await settled();
      },
      launcher: async (v: LauncherView) => {
        view = v;
        f.status.launcherPlanned();
        await settled();
      },
      pass: async (ms: number) => {
        t.mock.timers.tick(ms);
        await settled();
      },
      /** The context use in each event since, and in each report. */
      told: () =>
        f.sent
          .slice(from)
          .filter((e) => e.event === "state")
          .map((e) => percent((e.fields["status"] as never)["signals"])),
      reported: () => reports.map(percent),
      settled,
    };
  }

  // Fails if a change is not an event and a report alike; one within the interval is one, or is
  // lost at its end; one that went back by then is told; or a notice comes of any.
  it("at most one in the interval, then the values of its end", async (t) => {
    const f = await following(t);
    await f.set(used(10));
    assert.deepEqual(f.told(), [10]);
    await f.set(used(20));
    await f.set(used(30));
    await f.pass(SIGNALS_EVENT_MS - 1);
    assert.deepEqual(f.told(), [10], "within the interval");
    await f.pass(1);
    assert.deepEqual(f.told(), [10, 30], "the last value, once");
    await f.set(used(50));
    await f.set(used(31));
    await f.pass(SIGNALS_EVENT_MS);
    assert.deepEqual(f.told(), [10, 30], "back near what was told");
    await f.set(used(34));
    await f.set(used(36));
    assert.deepEqual(f.told(), [10, 30, 36], "small steps add up; at once after a rest");
    assert.deepEqual(f.reported(), f.told(), "another device is told the same");
    assert.deepEqual(f.notices, []);
  });

  // Fails if a question or the quota level waits for the interval, or an event for another
  // reason does not count the signals anew.
  it("a question at once; any other event counts anew", async (t) => {
    const f = await following(t);
    await f.set(used(10));
    await f.set(used(20));
    await f.set(question);
    assert.deepEqual(f.told(), [10, 20], "the question, with the newest context");
    await f.pass(SIGNALS_EVENT_MS);
    assert.deepEqual(f.told(), [10, 20], "nothing left to tell");
    await f.set(used(24));
    await f.launcher({ code: "backoff", until: "2026-12-25T01:00:00.000Z", restarts: 1 });
    assert.deepEqual(f.told(), [10, 20, 24]);
    await f.set(used(28));
    assert.deepEqual(f.told(), [10, 20, 24], "4 from what the launcher's event had");
  });

  // Fails if one who began to follow later is left with what it was first given: 9 points off,
  // while the others, told an older value, are not.
  for (const seats of [undefined, ["dev"]]) {
    const of = seats === undefined ? "the line" : "a seat by name";
    it(`the first value of a later follow of ${of} counts too`, async (t) => {
      const f = await following(t);
      await f.set(used(20));
      await f.pass(SIGNALS_EVENT_MS);
      await f.set(used(24));
      await f.open(seats);
      await f.settled();
      const before = f.told().length;
      await f.set(used(19));
      assert.ok(f.told().length > before, "5 from the 24 given to the second");
    });
  }

  // Fails if what the reporter took by itself (at a new connection, 5.10) does not count: other
  // devices would be left with it.
  it("what is reported at a new connection counts too", async (t) => {
    const f = await following(t);
    await f.set(used(20));
    await f.pass(SIGNALS_EVENT_MS);
    await f.set(used(24));
    await f.status.reportedSeat("default", "dev");
    await f.set(used(19));
    assert.deepEqual(f.reported(), [20, 19]);
  });

  // Fails if a timer of a stopped Status runs on.
  it("stopped: nothing more", async (t) => {
    const f = await following(t);
    await f.set(used(10));
    await f.set(used(20));
    f.status.stop();
    await f.pass(SIGNALS_EVENT_MS);
    assert.deepEqual(f.told(), [10]);
  });
});

describe("status.follow of a whole line (4.14, no seats)", () => {
  /** The events of stream `id` on `conn`, other than end, in order. */
  const events = (conn: RawConn, id: unknown) => async () =>
    conn.next((f) => f["stream"] === id && f["event"] !== "end");

  // Fails if a line with nothing on it does not give synced alone and keep the stream open, a
  // seat registered or a source registered later (before it connects) is not followed from its
  // current value, a
  // seat unregistered does not give gone (released), or seats given as [] or null are not
  // refused.
  it("waits on an empty line; names that appear later, and go", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const op = await w.open();
    const opened = await op.request("status.follow", {});
    assert.equal(opened["ok"], true, JSON.stringify(opened));
    const next = events(op, opened["id"]);
    assert.equal((await next())["event"], "synced", "alone: nothing on the line yet");
    await settle();
    assert.equal(op.pendingFrames(), 0);
    await w.seat("bot");
    const bot = await next();
    assert.deepEqual(
      [bot["event"], (bot["status"] as Record<string, unknown>)["seat"]],
      ["state", "bot"],
    );
    // Registered, not connected (yet): it is on the line all the same.
    w.store.identities.issueCredential("source", "default", "gh");
    // bot's own changes (its connection) may come first.
    await op.next(
      (f) =>
        f["stream"] === opened["id"] &&
        f["event"] === "state" &&
        (f["status"] as Record<string, unknown>)["seat"] === "gh",
    );
    ok(await op.request("seat.unregister", { seat: "bot" }));
    const gone = await op.next((f) => f["stream"] === opened["id"] && f["event"] === "gone");
    assert.deepEqual(
      { line: gone["line"], seat: gone["seat"], reason: gone["reason"] },
      { line: "default", seat: "bot", reason: "released" },
    );
    assert.equal(code(await op.request("status.follow", { seats: [] })), "bad_request");
    assert.equal(code(await op.request("status.follow", { seats: null })), "bad_request");
  });

  // Fails if the current value of every seat and source does not come before synced, a seat
  // declared in the local configuration later is not followed, or one no longer declared (and
  // not registered) does not give gone.
  it("the current values, then synced; declared seats come and go", async (t) => {
    const f = await lineFollow(t);
    await f.w.seat("bot");
    await f.w.source("gh");
    await f.open();
    assert.deepEqual(f.seen(), ["state:bot", "state:gh", "synced"]);
    f.declare(["dev"]);
    await until(() => f.seen().includes("state:dev"));
    f.declare([]);
    await until(() => f.seen().includes("gone:dev:released"));
    assert.equal(f.seen().filter((e) => e === "synced").length, 1, "synced only at the start");
  });

  /** Every Known's followers, by name (Status's own, for the leak checks). */
  const followers = (status: Status) =>
    [
      ...(
        status as unknown as { known: Map<string, { name: string; followers: Set<unknown> }> }
      ).known.values(),
    ].map((k) => [k.name, k.followers.size] as const);

  // Fails if a stream closed while its first values are still being given leaves its emit among
  // a name's followers (the names after the close added anyway), or a closed stream's emit stays
  // among them.
  it("closed while giving the first values, or after: nothing left behind", async (t) => {
    const f = await lineFollow(t);
    await f.w.seat("a");
    await f.w.seat("b");
    await f.w.seat("c");
    let close: (() => void) | null = null;
    const stream = {
      closed: false,
      emit: (event: string) => {
        if (event === "state" && !stream.closed) {
          stream.closed = true;
          (close as unknown as () => void)();
        }
      },
      onClose: (h: () => void) => {
        close = h;
      },
      onLost: () => {},
    };
    await f.status.streams()[0]?.[1].open(
      {
        conn: {} as Conn,
        caller: { kind: "operator", line: "default" },
        request: { id: "g", op: "status.follow", frame: {} },
      } as unknown as RequestContext,
      stream as unknown as Stream,
    );
    await settle();
    assert.deepEqual(
      followers(f.status).filter(([, n]) => n > 0),
      [],
      "closed at the first value",
    );
    await f.open();
    f.close();
    assert.deepEqual(
      followers(f.status).filter(([, n]) => n > 0),
      [],
      "closed after",
    );
  });

  // Fails if, after lost, the names of other devices (a line on the cloud) are not sent again
  // with the rest before synced: a remote seat its latest state, a remote source unknown; or an
  // operator's remote seat lacks session_name and account (null: not known here).
  it("after lost, the other devices' names sent again too", async (t) => {
    const unwatched: string[] = [];
    const f = await lineFollow(t, {
      isRemote: () => false,
      get: async () => null,
      follow: async () => () => {},
      wait: async () => null,
      names: () => [
        { kind: "seat", name: "w-2", holder: 1 },
        { kind: "source", name: "gh-2", holder: 1 },
      ],
      watch: (_line, seat) => () => unwatched.push(seat),
      latest: (line, seat) => ({ line, seat, state: "working", instance: `${seat}#1` }),
    });
    await f.w.seat("bot");
    await f.open();
    const state = (seat: string) =>
      (
        f.sent.find(
          (e) =>
            e.event === "state" && (e.fields["status"] as Record<string, unknown>)["seat"] === seat,
        )?.fields["status"] as Record<string, unknown>
      )?.["state"];
    assert.deepEqual(f.seen(), ["state:bot", "state:w-2", "state:gh-2", "synced"]);
    assert.deepEqual([state("w-2"), state("gh-2")], ["working", "unknown"]);
    // To an operator, a seat on another device has session_name and account, both null (4.14).
    const w2 = f.sent.find(
      (e) => (e.fields["status"] as Record<string, unknown> | undefined)?.["seat"] === "w-2",
    )?.fields["status"] as Record<string, unknown>;
    assert.deepEqual([w2["session_name"], w2["account"]], [null, null]);
    f.sent.length = 0;
    f.lose();
    await until(() => f.seen().includes("synced"));
    assert.deepEqual(f.seen(), ["state:bot", "state:w-2", "state:gh-2", "synced"]);
    f.close();
    assert.deepEqual(unwatched, ["w-2"], "closed: the remote seat no longer watched");
  });

  // Fails if a seat another device holds is given, followed, counted or reported by a record of
  // the same name left here (registered before the line was joined) or a declaration here, and
  // not as its own device says; or if a name that moves there while followed stays this one's.
  it("a seat held elsewhere with a record here: its own device's word", async (t) => {
    const held = new Set(["orch", "dev"]);
    const far = (seat: string) => ({
      line: "default",
      seat,
      state: "working",
      instance: "2.1",
      device_name: "laptop",
      remote_reason: null,
    });
    const f = await lineFollow(t, {
      isRemote: (_line, seat) => held.has(seat),
      get: async (_line, seat) => far(seat),
      list: async () => [...held].map(far) as never,
      follow: async () => () => {},
      wait: async () => null,
      names: () => [...held].map((name) => ({ kind: "seat" as const, name, holder: 2 })),
      watch: () => () => {},
      latest: (_line, seat) => far(seat) as never,
    });
    await f.w.seat("bot");
    await f.w.seat("orch");
    f.declare(["dev"]);
    const ask = async (op: string, frame: Record<string, unknown> = {}) => {
      const h = f.status.handlers().find(([name]) => name === op)?.[1];
      assert.ok(h, op);
      return (await h({
        conn: {} as Conn,
        caller: { kind: "operator", line: "default" },
        request: { id: "g", op, frame },
      } as unknown as RequestContext)) as Record<string, unknown>[];
    };
    const shown = (await ask("status.get")).map((o) => [o["seat"], o["state"], o["device_name"]]);
    assert.deepEqual(
      shown.filter(([seat]) => seat !== "bot"),
      [
        ["orch", "working", "laptop"],
        ["dev", "working", "laptop"],
      ],
    );
    assert.equal(shown.length, 3, "each name once");
    assert.deepEqual(f.status.seatNames("default"), ["bot"], "counted here: only its own");
    assert.equal(await f.status.currentSeat("default", "orch"), null, "not reported from here");

    await f.open();
    const states = () =>
      f.sent
        .filter((e) => e.event === "state")
        .map((e) => e.fields["status"] as Record<string, unknown>)
        .map((o) => `${o["seat"]}:${o["device_name"] ?? "here"}`);
    assert.deepEqual(states().sort(), ["bot:here", "dev:laptop", "orch:laptop"]);
    // The name goes to another device while it is followed: gone from here, then there.
    f.sent.length = 0;
    held.add("bot");
    f.status.namesChanged("default");
    await until(() => f.seen().includes("state:bot"));
    assert.deepEqual(f.seen(), ["gone:bot:released", "state:bot"]);
    assert.deepEqual(states(), ["bot:laptop"]);
  });

  // Fails if a seat on another device loses what its device reported (0033: its signals, the
  // attach command, its account's identifier) to this device's own reading (unknown, null).
  it("a remote seat keeps its device's signals and account", async (t) => {
    const REF = "QWxpY2VBY2NvdW50UmVmMDE";
    const f = await lineFollow(t, {
      isRemote: (_line, seat) => seat === "w-2",
      get: async (line, seat) => ({
        line,
        seat,
        state: "blocked",
        since: "2026-12-18T10:00:00.000Z",
        instance: "2.1",
        waiting_for: null,
        capabilities: null,
        signals: {
          question: { kind: "permission", since: "2026-12-18T10:00:00.000Z" },
          context: { state: "unknown", reason: "not_read" },
          background: { state: "unknown", reason: "not_read" },
          quota_level: "at",
        },
        attach_argv: ["claude", "attach", "x1"],
        account_ref: REF,
      }),
      follow: async () => () => {},
      wait: async () => null,
      names: () => [],
      watch: () => () => {},
      latest: () => null,
    });
    const get = f.status.handlers().find(([op]) => op === "status.get")?.[1];
    assert.ok(get);
    for (const caller of [
      { kind: "operator", line: "default" },
      { kind: "seat", line: "default", name: "bot" },
    ]) {
      const o = (
        (await get({
          conn: {} as Conn,
          caller,
          request: { id: "g", op: "status.get", frame: { seat: "w-2" } },
        } as unknown as RequestContext)) as Record<string, unknown>[]
      )[0] as Record<string, unknown>;
      const signals = o["signals"] as Record<string, unknown>;
      assert.equal(signals["quota_level"], "at", caller.kind);
      assert.equal((signals["question"] as Record<string, unknown>)["kind"], "permission");
      assert.equal(o["account_ref"], REF, caller.kind);
      assert.deepEqual(o["attach_argv"], ["claude", "attach", "x1"]);
    }
  });

  // Fails if status.get naming a seat on another device gives an operator no session_name and
  // account (null: not known here, whatever came with it), or gives a seat either, also when
  // the object came with them.
  it("a remote seat named in status.get: both null for an operator, absent for a seat", async (t) => {
    const f = await lineFollow(t, {
      isRemote: (_line, seat) => seat === "w-2",
      // As a peer of another version (or one that should not) might send it: with both.
      get: async (line, seat) => ({
        line,
        seat,
        state: "idle",
        instance: "w-2#1",
        session_name: "elsewhere",
        account: "/Users/someone-else/.claude",
      }),
      follow: async () => () => {},
      wait: async () => null,
      names: () => [],
      watch: () => () => {},
      latest: () => null,
    });
    const get = f.status.handlers().find(([op]) => op === "status.get")?.[1];
    assert.ok(get);
    const ask = async (caller: Record<string, unknown>) =>
      (
        (await get({
          conn: {} as Conn,
          caller,
          request: { id: "g", op: "status.get", frame: { seat: "w-2" } },
        } as unknown as RequestContext)) as Record<string, unknown>[]
      )[0] as Record<string, unknown>;
    const op = await ask({ kind: "operator", line: "default" });
    assert.deepEqual([op["session_name"], op["account"]], [null, null]);
    const seat = await ask({ kind: "seat", line: "default", name: "bot" });
    assert.equal("session_name" in seat || "account" in seat, false);
  });

  // Fails if a seat unregistered and registered again before the names are looked at is taken
  // for the same one: it must be gone, then there again (4.14).
  it("released and registered again between two looks: gone, then there", async (t) => {
    const f = await lineFollow(t);
    await f.w.seat("bot");
    await f.open();
    f.sent.length = 0;
    f.w.store.identities.removeSeat("default", "bot");
    f.w.store.identities.newInstance("default", "bot", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    await until(() => f.seen().includes("state:bot"));
    assert.deepEqual(f.seen().slice(0, 2), ["gone:bot:released", "state:bot"]);
  });

  // Fails if, after lost, the current values of every name and synced are not sent again, a
  // gone is sent for a name that went meanwhile, or a closed stream still gets events.
  it("after lost, every current value and synced, without gone; closed, nothing", async (t) => {
    const f = await lineFollow(t);
    await f.w.seat("bot");
    f.declare(["dev"]);
    await f.open();
    assert.deepEqual(f.seen(), ["state:bot", "state:dev", "synced"]);
    f.sent.length = 0;
    // dev goes and the lost comes in the same turn: the resend leaves it out, without a gone.
    f.declare([]);
    f.lose();
    await until(() => f.seen().includes("synced"));
    await settle();
    assert.deepEqual(f.seen(), ["state:bot", "synced"]);
    f.close();
    f.sent.length = 0;
    await f.w.seat("orch");
    f.declare(["dev"]);
    await settle();
    assert.deepEqual(f.seen(), []);
  });
});

describe("seat.wait (4.14)", () => {
  // Fails if a step before the seat's state now counts as a change since, when both share a
  // millisecond (here a clock that does not move): waiting for working, just after working then
  // idle were reported, must not return at once with that working (#90).
  it("from the state now: an earlier step at the same time is not a change since", async (t) => {
    // Now, and staying there (not a fixed date: the history is pruned by the real clock).
    const at = Date.now();
    const w = await world(t, { version: 1 }, (store) => ({
      states: new States({ store, declarations: new AdapterDeclarations([]), now: () => at }),
    }));
    const op = await w.open();
    const bot = await w.seat("bot");
    ok(await report(bot, "working"));
    // Read in between, so that working is a step of the history (as the earlier test does).
    await stateIs(op, "bot", "working");
    ok(await report(bot, "idle"));
    await stateIs(op, "bot", "idle");
    assert.equal(
      code(await op.request("seat.wait", { seat: "bot", until: ["working"], timeout_ms: 30 })),
      "timeout",
    );
    // The state now not read before the wait (idle written to the history by the wait itself):
    // the working before it does not count either.
    ok(await report(bot, "working"));
    await stateIs(op, "bot", "working");
    ok(await report(bot, "idle"));
    assert.equal(
      code(await op.request("seat.wait", { seat: "bot", until: ["working"], timeout_ms: 30 })),
      "timeout",
    );
    // The state now already wanted: at once.
    assert.equal(
      ok(await op.request("seat.wait", { seat: "bot", until: ["idle"] }))["state"],
      "idle",
    );
    // A change after the wait began is still seen.
    const waiting = op.request("seat.wait", { seat: "bot", until: ["working"] });
    ok(await report(bot, "working"));
    assert.equal(ok(await waiting)["state"], "working");
  });

  // Fails if a state already met does not return at once, a later one is not waited for, or
  // timeout_ms and until are not checked.
  it("now, or the next change into until; timeout", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    ok(await report(bot, "working"));
    await stateIs(op, "bot", "working");
    assert.equal(
      ok(await op.request("seat.wait", { seat: "bot", until: ["working", "blocked"] }))["state"],
      "working",
    );
    const waiting = op.request("seat.wait", { seat: "bot", until: ["idle"] });
    ok(await report(bot, "idle"));
    assert.equal(ok(await waiting)["state"], "idle");
    assert.equal(
      code(await op.request("seat.wait", { seat: "bot", until: ["working"], timeout_ms: 30 })),
      "timeout",
    );
    for (const bad of [
      { until: [] },
      { until: ["connected"] },
      { until: "idle" },
      { until: ["idle"], timeout_ms: -1 },
    ]) {
      assert.equal(code(await op.request("seat.wait", { seat: "bot", ...bad })), "bad_request");
    }
  });

  // Fails if `after` lets a state from before the turn start count (the seat idle when it took
  // the message), does not wait for that turn start, returns a step from before it, or returns
  // the current state rather than the step that met the condition.
  it("after: only what came after the turn start (a take)", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    ok(await report(bot, "idle"));
    await stateIs(op, "bot", "idle");
    const id = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "do it" }))[
      "id"
    ] as string;
    const w1 = waiting(op, { until: ["idle"], after: id });
    // Taken at a turn start (its turn starts at once), the seat still reported idle.
    ok(await bot.request("inbox.take", { at: "turn_start" }));
    await settle();
    assert.equal(w1.done(), false, "the idle from before the turn start does not count");
    ok(await report(bot, "working"));
    ok(await report(bot, "idle"));
    const met = ok(await w1.reply);
    ok(await report(bot, "working"));
    assert.equal(met["state"], "idle");
    const started = w.store.messaging.delivery(id, "bot")?.turnStartedAt as string;
    assert.ok(String(met["since"]) >= started, "a step from the turn start on");
    // Asked again later: the step that met it, not the current state.
    const again = ok(await op.request("seat.wait", { seat: "bot", until: ["idle"], after: id }));
    assert.equal(again["state"], "idle");
    assert.equal(again["since"], met["since"]);
    assert.equal(again["seat"], "bot");
    // A short id (0037): the end of the id, any case, is the same message.
    const short = ok(
      await op.request("seat.wait", {
        seat: "bot",
        until: ["idle"],
        after: id.slice(-6).toLowerCase(),
      }),
    );
    assert.equal(short["since"], met["since"]);
  });

  // Fails if a push is not waited for along 4.14's turn boundaries: now into a running turn
  // (that turn's idle counts, even at the very moment its turn start is recorded), turn handed
  // while idle (the next busy, then idle), and the hook's turn start.
  it("after: the turn boundaries of a push", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    const send = async () =>
      ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))["id"] as string;

    ok(await report(bot, "working"));
    await stateIs(op, "bot", "working");
    const now = await send();
    pushed(w, now, "now", true);
    const w1 = waiting(op, { until: ["idle"], after: now });
    await settle();
    assert.equal(w1.done(), false);
    ok(await report(bot, "idle"));
    const met = ok(await w1.reply);
    assert.equal(met["since"], w.store.messaging.delivery(now, "bot")?.turnStartedAt);

    const turn = await send();
    pushed(w, turn, "turn", false);
    const w2 = waiting(op, { until: ["idle"], after: turn });
    ok(await report(bot, "working"));
    await settle();
    assert.equal(w2.done(), false, "the turn started; not idle since");
    ok(await report(bot, "idle"));
    assert.equal(ok(await w2.reply)["state"], "idle");

    ok(await report(bot, "working"));
    const hooked = await send();
    pushed(w, hooked, "turn", true);
    const w3 = waiting(op, { until: ["working"], after: hooked });
    await settle();
    assert.equal(w3.done(), false, "working, but from before its turn start");
    ok(await bot.request("seat.report", { seq: ++seq, observed: { turn: "start" } }));
    ok(await report(bot, "blocked"));
    ok(await report(bot, "working"));
    const w3met = ok(await w3.reply);
    assert.ok(
      String(w3met["since"]) >= (w.store.messaging.delivery(hooked, "bot")?.turnStartedAt ?? ""),
    );
  });

  // Fails if, on a host that confirms, the wait returns before the ack, or counts its turn from
  // the ack rather than from the hand-over (a harness acks after doing the whole turn).
  it("after: a host that confirms, the ack after the turn's idle", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const bot = await w.seat("bot", { push: [], take: ["now", "turn", "passive"], confirms: true });
    const orch = await w.seat("orch");
    ok(await report(bot, "idle"));
    const id = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))[
      "id"
    ] as string;
    ok(await bot.request("inbox.take", { at: "turn_start" }));
    const w1 = waiting(op, { until: ["idle"], after: id });
    ok(await report(bot, "working"));
    ok(await report(bot, "idle"));
    await settle();
    assert.equal(w1.done(), false, "not confirmed yet");
    ok(await bot.request("inbox.ack", { ids: [id], stage: "confirmed" }));
    const met = ok(await w1.reply);
    assert.equal(met["state"], "idle");
  });

  // Fails if a message its recipient read (msg.get) is not taken for a turn start from that
  // moment, whether it was never handed over or handed over and read before its turn started.
  it("after: a read counts from the read", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    const send = async () =>
      ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))["id"] as string;
    ok(await report(bot, "idle"));
    const never = await send();
    const w1 = waiting(op, { until: ["idle"], after: never });
    await settle();
    assert.equal(w1.done(), false, "neither handed nor read: the idle before does not count");
    ok(await bot.request("msg.get", { message_id: never }));
    ok(await report(bot, "working"));
    ok(await report(bot, "idle"));
    const met = ok(await w1.reply);
    assert.equal(met["state"], "idle");
    assert.ok(
      String(met["since"]) >= (w.store.messaging.delivery(never, "bot")?.turnStartedAt ?? ""),
    );

    ok(await report(bot, "working"));
    const handed = await send();
    pushed(w, handed, "turn", true);
    const w2 = waiting(op, { until: ["idle"], after: handed });
    ok(await bot.request("msg.get", { message_id: handed }));
    // Handed while busy, mode turn: without the read it would need idle and busy again.
    ok(await report(bot, "idle"));
    assert.equal(ok(await w2.reply)["state"], "idle");
  });

  // Fails if a message marked unconfirmed, before the wait or while it waits, does not end it
  // with delivery_unconfirmed.
  it("after: unconfirmed ends the wait", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    ok(await report(bot, "working"));
    const send = async () =>
      ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))["id"] as string;
    const before = await send();
    pushed(w, before, "turn", true);
    w.store.messaging.markUnconfirmed({ line: "default", seat: "bot" });
    assert.equal(
      code(await op.request("seat.wait", { seat: "bot", until: ["idle"], after: before })),
      "delivery_unconfirmed",
    );
    const during = await send();
    pushed(w, during, "turn", true);
    const w1 = waiting(op, { until: ["idle"], after: during });
    await settle();
    assert.equal(w1.done(), false);
    w.store.messaging.markUnconfirmed({ line: "default", seat: "bot" });
    ok(await report(bot, "blocked"));
    assert.equal(code(await w1.reply), "delivery_unconfirmed");
  });

  // Fails if `after` names no delivery to the seat and is not not_found, a held message is not
  // not_allowed, one stopped at failed is not delivery_failed, or one whose states are no longer
  // kept is answered.
  it("after: not_found, not_allowed, delivery_failed, history gone", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    const wait = (after: unknown) =>
      op.request("seat.wait", { seat: "bot", until: ["idle"], after, timeout_ms: 200 });
    assert.equal(code(await wait("01J0000000000000000000000A")), "not_found");
    assert.equal(code(await wait("not an id")), "not_found");
    const held = ok(
      await orch.request("msg.publish", { subject: "seat.bot", body: "x", deliver: "hold" }),
    )["id"];
    assert.equal(code(await wait(held)), "not_allowed");
    const failed = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "y" }))["id"];
    raw(w.store)
      .prepare("UPDATE deliveries SET stage = 'failed' WHERE message_id = ?")
      .run(failed as string);
    assert.equal(code(await wait(failed)), "delivery_failed");
    const old = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "z" }))["id"];
    ok(await bot.request("inbox.take", { at: "turn_start" }));
    for (let i = 0; i <= STATUS_HISTORY_MAX; i++) {
      ok(await report(bot, i % 2 === 0 ? "working" : "blocked"));
    }
    await stateIs(op, "bot", "working");
    assert.equal(code(await wait(old)), "not_found");
    assert.equal(
      code(
        await wait(ok(await orch.request("msg.publish", { subject: "seat.bot", body: "w" }))["id"]),
      ),
      "timeout",
    );
  });
});

describe("$sys.seat (4.6, 4.7)", () => {
  // Fails if a subscriber does not first get the current value, misses a change, or a notice
  // carries waiting_for (free text).
  it("the current value, then each change, in fixed words", async (t) => {
    const w = await world(t);
    const op = await w.open();
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    ok(await report(bot, "working"));
    await stateIs(op, "bot", "working");
    ok(await orch.request("sub.add", { subject: "$sys.seat.bot" }));
    assert.deepEqual(notices(w, "orch", "bot"), ["seat bot is working\n"]);
    ok(await report(bot, "blocked", { waiting_for: "rm -rf / please" }));
    await until(() => notices(w, "orch", "bot").length === 2);
    assert.deepEqual(notices(w, "orch", "bot"), ["seat bot is working\n", "seat bot is blocked\n"]);
    // waiting_for alone: no notice.
    ok(await report(bot, "blocked", { waiting_for: "something else" }));
    ok(await report(bot, "idle"));
    await until(() => notices(w, "orch", "bot").length === 3);
    assert.equal(notices(w, "orch", "bot")[2], "seat bot is idle\n");
  });

  // Fails if the launcher's account in a notice carries a value without a fixed syntax.
  it("the launcher's code and its numbers, times and host kind", () => {
    const body = (launcher: Record<string, string | number>) =>
      notice({ kind: "seat_state", seat: "dev", state: "failed", launcher }).body;
    assert.equal(
      body({ code: "too_many_restarts", restarts: 5, window_ms: 600_000 }),
      "seat dev is failed (too_many_restarts: restarts 5, window_ms 600000)\n",
    );
    assert.equal(
      body({ code: "backoff", until: "2026-01-01T00:00:00.000Z", restarts: 2 }),
      "seat dev is failed (backoff: until 2026-01-01T00:00:00.000Z, restarts 2)\n",
    );
    assert.equal(
      body({ code: "no_adapter", kind: "claude-code" }),
      "seat dev is failed (no_adapter: kind claude-code)\n",
    );
    assert.equal(body({ code: "paused" }), "seat dev is failed (paused)\n");
    for (const bad of [
      { code: "no_adapter", kind: "claude code; run this" },
      { code: "Not A Code" },
      { code: "backoff", restarts: -1 },
      { code: "x", "bad key": 1 },
    ]) {
      assert.throws(() => body(bad), JSON.stringify(bad));
    }
  });
});

describe("the launcher's account (4.8, 4.14)", () => {
  /** A Status over the world's store and states, with a launcher account the test sets. */
  async function withLauncher(t: TestContext) {
    const w = await world(t);
    await w.seat("bot");
    let view: LauncherView | null = null;
    const sent: SeatNotice[] = [];
    const status = new Status({
      store: w.store,
      states: w.local.states as States,
      live: async () => true,
      connected: () => false,
      launcher: () => view,
      declared: () => [],
      notify: (n) => sent.push(n),
    });
    t.after(() => status.stop());
    const set = (v: LauncherView | null) => {
      view = v;
    };
    return { w, status, set, sent };
  }

  // Fails if a seat the launcher holds failed is not failed, a change of its account alone
  // reaches neither followers nor $sys.seat, or a change of its numbers alone is noticed.
  it("failed while held failed; a change of account is followed and noticed", async (t) => {
    const { status, set, sent } = await withLauncher(t);
    const seen: Record<string, unknown>[] = [];
    const handler = status.streams()[0]?.[1];
    await handler?.open(
      {
        conn: {} as Conn,
        caller: { kind: "operator", line: "default" },
        request: { id: "f", op: "status.follow", frame: { seats: ["bot"] } },
      } as unknown as RequestContext,
      {
        closed: false,
        emit: (_e: string, f: Record<string, unknown>) =>
          seen.push(f["status"] as Record<string, unknown>),
        onClose: () => {},
        onLost: () => {},
      } as unknown as Stream,
    );
    status.launcherPlanned();
    set({ code: "backoff", until: "2026-01-01T00:00:00.000Z", restarts: 1 });
    status.launcherPlanned();
    await until(() => seen.length === 2);
    assert.deepEqual(seen[1]?.["launcher"], {
      code: "backoff",
      until: "2026-01-01T00:00:00.000Z",
      restarts: 1,
    });
    // The same code with other numbers: followed, but no notice (its words would not change
    // what it says: still backoff).
    set({ code: "backoff", until: "2026-01-01T00:01:00.000Z", restarts: 2 });
    status.launcherPlanned();
    await until(() => seen.length === 3);
    set({ code: "too_many_restarts", restarts: 5, window_ms: 600_000 });
    status.launcherPlanned();
    await until(() => seen.length === 4);
    assert.equal(seen[3]?.["state"], "failed");
    assert.deepEqual(
      sent.map((n) => [n.state, n.launcher?.code]),
      [
        ["unknown", "backoff"],
        ["failed", "too_many_restarts"],
      ],
    );
  });

  // Fails if a seat the launcher holds failed because the host was not trusted is not failed
  // (4.14 host_untrusted: the seat is marked failed), to followers and in its notice.
  it("host_untrusted: failed", async (t) => {
    const { status, set, sent } = await withLauncher(t);
    const seen: Record<string, unknown>[] = [];
    const handler = status.streams()[0]?.[1];
    await handler?.open(
      {
        conn: {} as Conn,
        caller: { kind: "operator", line: "default" },
        request: { id: "f", op: "status.follow", frame: { seats: ["bot"] } },
      } as unknown as RequestContext,
      {
        closed: false,
        emit: (_e: string, f: Record<string, unknown>) =>
          seen.push(f["status"] as Record<string, unknown>),
        onClose: () => {},
        onLost: () => {},
      } as unknown as Stream,
    );
    status.launcherPlanned();
    set({ code: "host_untrusted", cwd: "/home/alice/projects/app" });
    status.launcherPlanned();
    await until(() => seen.length === 2);
    assert.equal(seen[1]?.["state"], "failed");
    assert.deepEqual(seen[1]?.["launcher"], {
      code: "host_untrusted",
      cwd: "/home/alice/projects/app",
    });
    assert.deepEqual(
      sent.map((n) => [n.state, n.launcher?.code]),
      [["failed", "host_untrusted"]],
    );
  });
});

describe("start_failed (4.14 launcher)", () => {
  async function withLauncher(t: TestContext) {
    const w = await world(t);
    await w.seat("bot");
    let view: LauncherView | null = null;
    const status = new Status({
      store: w.store,
      states: w.local.states as States,
      live: async () => true,
      connected: () => false,
      launcher: () => view,
      declared: () => [],
    });
    t.after(() => status.stop());
    return {
      status,
      set: (v: LauncherView | null) => {
        view = v;
      },
    };
  }
  const failure = (retry: "none" | "on_message"): LauncherView => ({
    code: "start_failed",
    at: "2026-12-18T10:00:00.000Z",
    reason: "spawn_failed",
    retry,
    message: "claude: not found",
  });

  // Fails if a seat whose launch failed and is not tried again (retry none) is not failed, or one
  // that is tried again on a message (retry on_message) is: it stays stopped, saying why.
  it("retry none: failed; retry on_message: not failed, launcher says why", async (t) => {
    const { status, set } = await withLauncher(t);
    set(failure("none"));
    status.launcherPlanned();
    const none = await status.currentSeat("default", "bot");
    assert.equal(none?.state, "failed");
    assert.deepEqual(none?.launcher, failure("none"));
    set(failure("on_message"));
    status.launcherPlanned();
    const later = await status.currentSeat("default", "bot");
    assert.notEqual(later?.state, "failed");
    assert.deepEqual(later?.launcher, failure("on_message"));
  });
});

describe("the account of a seat's instance (4.7, 4.13; 0033)", () => {
  // Fails if the state object does not give the identifier and display name of the account its
  // instance runs in to every caller here (all this user's, 0033), gives a seat the account's
  // path, or gives either for an instance in no account taken in.
  it("account_ref and account_label to every caller here; the path to operators only", async (t) => {
    const w = await world(t);
    await w.seat("bot");
    const dir = "/home/alice/.claude-accounts/work";
    const status = new Status({
      store: w.store,
      states: w.local.states as States,
      live: async () => true,
      connected: () => false,
      launcher: () => null,
      declared: () => [],
      accountOf: (host, env) =>
        host === "claude-code" && env["CLAUDE_CONFIG_DIR"] === dir
          ? { account_ref: "Rk9vQmFyQmF6UXV4UXV1eA", label: "work" }
          : null,
    });
    t.after(() => status.stop());
    const get = status.handlers().find(([op]) => op === "status.get")?.[1];
    assert.ok(get);
    const ask = async (caller: Record<string, unknown>) =>
      (
        (await get({
          conn: {} as Conn,
          caller,
          request: { id: "g", op: "status.get", frame: { seat: "bot" } },
        } as unknown as RequestContext)) as Record<string, unknown>[]
      )[0] as Record<string, unknown>;
    const setEnv = (env: Record<string, string>) =>
      raw(w.store)
        .prepare(
          "UPDATE instances SET host = 'claude-code', host_env = ? WHERE line = 'default' AND seat = 'bot' AND ended IS NULL",
        )
        .run(JSON.stringify(env));
    setEnv({ CLAUDE_CONFIG_DIR: dir });
    const op = await ask({ kind: "operator", line: "default" });
    assert.deepEqual([op["account_ref"], op["account_label"]], ["Rk9vQmFyQmF6UXV4UXV1eA", "work"]);
    const seat = await ask({ kind: "seat", line: "default", name: "orch" });
    // A seat here is this user's: the display name too (0033), never the path.
    assert.deepEqual(
      [seat["account_ref"], seat["account_label"]],
      ["Rk9vQmFyQmF6UXV4UXV1eA", "work"],
    );
    assert.equal("account" in seat, false);
    setEnv({ CLAUDE_CONFIG_DIR: "/somewhere/else" });
    const none = await ask({ kind: "operator", line: "default" });
    assert.deepEqual([none["account_ref"], none["account_label"]], [null, null]);
  });
});

describe("turn_started_at (4.14 结束)", () => {
  // Fails if a delivery's turn start is not set by the first turn start after it was handed
  // over (or by its recipient reading it), or is moved by a later one.
  it("set once, by the first turn start or a read", async (t) => {
    const w = await world(t);
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    const send = async () =>
      ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))["id"] as string;
    const turnStart = (id: string) => w.store.messaging.delivery(id, "bot")?.turnStartedAt;
    const taken = await send();
    assert.equal(turnStart(taken), null);
    ok(await bot.request("inbox.take", { at: "turn_start" }));
    const at = turnStart(taken);
    assert.ok(at !== null && at !== undefined, "a take's turn starts as it is taken");
    const read = await send();
    pushed(w, read, "turn", false);
    ok(await bot.request("msg.get", { message_id: read }));
    const readAt = turnStart(read);
    assert.ok(readAt !== null && readAt !== undefined, "a read");
    await new Promise((r) => setTimeout(r, 5));
    ok(await report(bot, "idle"));
    ok(await report(bot, "working"));
    assert.equal(turnStart(read), readAt, "not moved by the turn after it");
    assert.equal(turnStart(taken), at, "not moved");
  });

  // Fails if, on a host that confirms, a delivery confirmed by its ack before any turn started
  // does not get its turn start from the hook's turn:start, or from a read after the ack.
  it("confirmed by an ack, then the hook's turn start or a read", async (t) => {
    const w = await world(t);
    const bot = await w.seat("bot", { push: [], take: ["now", "turn", "passive"], confirms: true });
    const orch = await w.seat("orch");
    const id = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))[
      "id"
    ] as string;
    raw(w.store)
      .prepare(
        `UPDATE deliveries SET stage = 'handed', mode_used = 'turn', awaits_ack = 1,
           handed_at = ? WHERE message_id = ?`,
      )
      .run(new Date().toISOString(), id);
    ok(await bot.request("inbox.ack", { ids: [id], stage: "confirmed" }));
    assert.equal(w.store.messaging.delivery(id, "bot")?.turnStartedAt, null);
    ok(await bot.request("seat.report", { seq: ++seq, observed: { turn: "start" } }));
    assert.ok(w.store.messaging.delivery(id, "bot")?.turnStartedAt);
    // Confirmed by its ack, then read by its recipient: the read counts.
    const acked = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "y" }))[
      "id"
    ] as string;
    raw(w.store)
      .prepare(
        `UPDATE deliveries SET stage = 'handed', mode_used = 'turn', awaits_ack = 1,
           handed_at = ? WHERE message_id = ?`,
      )
      .run(new Date().toISOString(), acked);
    ok(await bot.request("inbox.ack", { ids: [acked], stage: "confirmed" }));
    ok(await bot.request("msg.get", { message_id: acked }));
    assert.ok(w.store.messaging.delivery(acked, "bot")?.turnStartedAt, "read after its ack");
  });
});

describe("seat.wait's history (4.14)", () => {
  /** A Status over a world, its clock the test's. */
  async function clocked(t: TestContext) {
    const w = await world(t);
    let clock = Date.now();
    const startedAt = clock;
    const status = new Status({
      store: w.store,
      states: w.local.states as States,
      live: async () => true,
      connected: () => false,
      launcher: () => null,
      declared: () => [],
      now: () => clock,
    });
    t.after(() => status.stop());
    const wait = status.handlers().find(([op]) => op === "seat.wait")?.[1] as (
      ctx: RequestContext,
    ) => Promise<unknown>;
    const socket = new EventEmitter();
    const conn = { socket } as unknown as Conn;
    const ctx = (frame: Record<string, unknown>) =>
      ({
        conn,
        caller: { kind: "operator", line: "default" },
        // Bounded: a wait that should end but does not fails with timeout, not by hanging.
        request: { id: "w", op: "seat.wait", frame: { seat: "bot", timeout_ms: 5000, ...frame } },
      }) as unknown as RequestContext;
    return {
      w,
      status,
      wait,
      ctx,
      socket,
      advance: (ms: number) => {
        clock += ms;
      },
      startedAt,
    };
  }

  const refusedWith = async (p: Promise<unknown>, wanted: string) =>
    assert.equal(
      await p.then(
        () => "resolved",
        (e: { code?: string }) => e.code,
      ),
      wanted,
    );

  // Fails if a turn start older than STATUS_HISTORY_MS is answered (the seat's states since
  // then are no longer all kept), however quiet the seat has been since.
  it("older than an hour: not_found", async (t) => {
    const c = await clocked(t);
    const bot = await c.w.seat("bot");
    const orch = await c.w.seat("orch");
    const id = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))[
      "id"
    ] as string;
    ok(await bot.request("inbox.take", { at: "turn_start" }));
    c.advance(STATUS_HISTORY_MS + 60_000);
    await refusedWith(c.wait(c.ctx({ until: ["idle"], after: id })), "not_found");
  });

  // Fails if a turn start from before this process (a restart: its states then are not kept)
  // is answered.
  it("from before this process: not_found", async (t) => {
    const c = await clocked(t);
    const bot = await c.w.seat("bot");
    const orch = await c.w.seat("orch");
    const id = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))[
      "id"
    ] as string;
    ok(await bot.request("inbox.take", { at: "turn_start" }));
    raw(c.w.store)
      .prepare("UPDATE deliveries SET turn_started_at = ? WHERE message_id = ?")
      // A minute before this process started: within the hour, still not kept.
      .run(new Date(c.startedAt - 60_000).toISOString(), id);
    await refusedWith(c.wait(c.ctx({ until: ["idle"], after: id })), "not_found");
    const old = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "y" }))[
      "id"
    ] as string;
    raw(c.w.store)
      .prepare(
        `UPDATE deliveries SET stage = 'handed', awaits_ack = 0, handed_at = '2000-01-01T00:00:00.000Z'
         WHERE message_id = ?`,
      )
      .run(old);
    await refusedWith(c.wait(c.ctx({ until: ["idle"], after: old })), "not_found");
  });

  // Fails if each wait adds its own close listener to the connection (more than ten warn), or
  // a closed connection leaves its waits pending.
  it("one close listener per connection", async (t) => {
    const c = await clocked(t);
    await c.w.seat("bot");
    const waits = Array.from({ length: 12 }, () =>
      c.wait(c.ctx({ until: ["failed"] })).catch((e: { code?: string }) => e.code),
    );
    await settle();
    assert.equal(c.socket.listenerCount("close"), 1);
    c.socket.emit("close");
    assert.deepEqual(await Promise.all(waits), Array(12).fill("internal"));
    assert.equal(c.socket.listenerCount("close"), 0);
  });
});

describe("the order of computations (4.14)", () => {
  /**
   * A Status over a world with seat bot (a harness), whose live() can be held: `hold()` makes
   * the next call wait until `release()`.
   */
  async function held(t: TestContext) {
    const w = await world(t);
    const bot = await w.seat("bot");
    let next: Promise<void> | null = null;
    let release: () => void = () => {};
    let entered = false;
    const status = new Status({
      store: w.store,
      states: w.local.states as States,
      live: async () => {
        const gate = next;
        next = null;
        if (gate !== null) {
          entered = true;
          await gate;
        }
        return true;
      },
      connected: () => false,
      launcher: () => null,
      declared: () => [],
    });
    t.after(() => status.stop());
    const hold = () => {
      next = new Promise((resolve) => {
        release = resolve;
      });
    };
    const get = status.handlers().find(([op]) => op === "status.get")?.[1] as (
      ctx: RequestContext,
    ) => Promise<unknown>;
    const read = () =>
      get({
        conn: {} as Conn,
        caller: { kind: "operator", line: "default" },
        request: { id: "g", op: "status.get", frame: { seat: "bot" } },
      } as unknown as RequestContext);
    return { w, bot, status, hold, release: () => release(), read, entered: () => entered };
  }

  // Fails if a read computed after a change, while the change's own computation waits behind
  // it, hides the change from the followers (they must hear of what was last sent to them, not
  // of what was last computed).
  it("a read does not hide a change from followers", async (t) => {
    const h = await held(t);
    ok(await report(h.bot, "idle"));
    const seen: string[] = [];
    await h.status.streams()[0]?.[1].open(
      {
        conn: {} as Conn,
        caller: { kind: "operator", line: "default" },
        request: { id: "f", op: "status.follow", frame: { seats: ["bot"] } },
      } as unknown as RequestContext,
      {
        closed: false,
        emit: (_e: string, f: Record<string, unknown>) =>
          seen.push((f["status"] as Record<string, unknown>)["state"] as string),
        onClose: () => {},
        onLost: () => {},
      } as unknown as Stream,
    );
    await until(() => seen.length === 1);
    // Read A waits in live(); read B queues behind it; then the change queues behind B.
    h.hold();
    const a = h.read();
    const b = h.read();
    ok(await report(h.bot, "working"));
    h.release();
    await Promise.all([a, b]);
    await until(() => seen.length === 2, 2000);
    assert.deepEqual(seen, ["idle", "working"]);
  });

  // Fails if Status.notice() (the current value for a new $sys.seat subscriber) computes beside
  // the queue rather than in it.
  it("notice() waits its turn in the queue", async (t) => {
    const h = await held(t);
    ok(await report(h.bot, "working"));
    h.hold();
    const a = h.read();
    await until(() => h.entered());
    let done = false;
    const n = h.status.notice("default", "bot").then((v) => {
      done = true;
      return v;
    });
    await settle();
    assert.equal(done, false, "behind the held read");
    h.release();
    await a;
    assert.equal((await n)?.state, "working");
  });

  // Fails if a notice that cannot be sent keeps the waiters from hearing of the change.
  it("a failing notice does not hold back waiters", async (t) => {
    const w = await world(t);
    const bot = await w.seat("bot");
    const status = new Status({
      store: w.store,
      states: w.local.states as States,
      live: async () => true,
      connected: () => false,
      launcher: () => null,
      declared: () => [],
      notify: () => {
        throw new Error("cannot send");
      },
    });
    t.after(() => status.stop());
    const wait = status.handlers().find(([op]) => op === "seat.wait")?.[1] as (
      ctx: RequestContext,
    ) => Promise<unknown>;
    const reply = wait({
      conn: { socket: new EventEmitter() } as unknown as Conn,
      caller: { kind: "operator", line: "default" },
      request: {
        id: "w",
        op: "seat.wait",
        frame: { seat: "bot", until: ["blocked"], timeout_ms: 5000 },
      },
    } as unknown as RequestContext);
    ok(await report(bot, "working"));
    ok(await report(bot, "blocked"));
    assert.equal(((await reply) as Record<string, unknown>)["state"], "blocked");
  });

  // Fails if a subscription stays when its current value could not be sent.
  it("sub.add: no subscription if the current value cannot be sent", async (t) => {
    const w = await world(t);
    await w.seat("bot");
    const orch = await w.seat("orch");
    const messages = w.local.messages as NonNullable<typeof w.local.messages>;
    const states = messages.seatStates;
    assert.ok(states);
    messages.seatStates = {
      ...states,
      current: async () => {
        throw new Error("cannot compute");
      },
    };
    assert.equal(code(await orch.request("sub.add", { subject: "$sys.seat.bot" })), "internal");
    const list = ok(await orch.request("sub.list")) as unknown as { subject: string }[];
    assert.ok(!list.some((s) => s.subject === "$sys.seat.bot"), JSON.stringify(list));
  });
});

describe("the clock of turn starts (4.14)", () => {
  // Fails if the local process does not give Delivery and Queries the clock of its States
  // (seat.wait compares the turn starts they record with the states' steps).
  it("the local process wires the states' clock in", async (t) => {
    const fixed = Date.parse("2031-01-01T00:00:00.000Z");
    const at = new Date(fixed).toISOString();
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    const local = inProcessWithStore(t, sb, (store) => ({
      ...fileParts(openFileStores(sb.home, store, () => {})),
      states: new States({ store, declarations: new AdapterDeclarations(), now: () => fixed }),
    }));
    await local.start(identity(sb.home));
    const store = local.store as Store;
    const connect = async (name: string) => {
      store.identities.newInstance(
        "default",
        name,
        "operator",
        { push: [], take: ["now", "turn", "passive"], confirms: false },
        { host: null, sessionId: null, hostPid: null, hostStart: null },
      );
      const { credential } = store.identities.issueCredential("seat", "default", name);
      const conn = await sb.raw();
      t.after(() => conn.close());
      await conn.hello({ credential });
      return conn;
    };
    const bot = await connect("bot");
    const orch = await connect("orch");
    const send = async () =>
      ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))["id"] as string;
    const turnStart = (id: string) => store.messaging.delivery(id, "bot")?.turnStartedAt;
    const taken = await send();
    ok(await bot.request("inbox.take", { at: "turn_start" }));
    assert.equal(turnStart(taken), at, "a take");
    const read = await send();
    ok(await bot.request("msg.get", { message_id: read }));
    assert.equal(turnStart(read), at, "a read");
    const told = await send();
    raw(store)
      .prepare(
        `UPDATE deliveries SET stage = 'handed', mode_used = 'turn', awaits_ack = 0,
           handed_at = ? WHERE message_id = ?`,
      )
      .run(new Date().toISOString(), told);
    local.delivery?.turnStarted("default", "bot");
    assert.equal(turnStart(told), at, "a turn start Delivery is told of");
  });

  // Fails if a read moves a turn start already recorded: one after the turn started, or a
  // second read.
  it("a read does not move a turn start", async (t) => {
    const w = await world(t);
    const bot = await w.seat("bot");
    const orch = await w.seat("orch");
    const send = async () =>
      ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))["id"] as string;
    const turnStart = (id: string) => w.store.messaging.delivery(id, "bot")?.turnStartedAt;
    const taken = await send();
    ok(await bot.request("inbox.take", { at: "turn_start" }));
    const first = turnStart(taken);
    await new Promise((r) => setTimeout(r, 5));
    ok(await bot.request("msg.get", { message_id: taken }));
    assert.equal(turnStart(taken), first, "read after its turn start");
    const read = await send();
    ok(await bot.request("msg.get", { message_id: read }));
    const once = turnStart(read);
    await new Promise((r) => setTimeout(r, 5));
    ok(await bot.request("msg.get", { message_id: read }));
    assert.equal(turnStart(read), once, "read twice");
  });

  // Fails if a take's hand-over, a turn start Delivery is told of, or a read is recorded by the
  // store's clock rather than the states' (seat.wait's `after` compares one clock).
  it("the states' clock, for takes, turn starts and reads", async (t) => {
    const w = await world(t);
    await w.seat("bot");
    const orch = await w.seat("orch");
    const send = async () =>
      ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))["id"] as string;
    const fixed = Date.parse("2030-01-01T00:00:00.000Z");
    const at = new Date(fixed).toISOString();
    const messages = w.local.messages as NonNullable<typeof w.local.messages>;
    const delivery = new Delivery({ store: w.store, messages, turnClock: () => fixed });
    t.after(() => delivery.stop());
    const taken = await send();
    const take = delivery.handlers().find(([op]) => op === "inbox.take")?.[1] as (
      ctx: RequestContext,
    ) => Promise<Written>;
    const instance = w.store.identities.seat("default", "bot")?.instance?.instance;
    const written = await take({
      conn: { socket: new EventEmitter() } as unknown as Conn,
      caller: { kind: "seat", line: "default", name: "bot", instance },
      request: { id: "t", op: "inbox.take", frame: { at: "turn_start" } },
    } as unknown as RequestContext);
    written.written(true);
    assert.equal(w.store.messaging.delivery(taken, "bot")?.turnStartedAt, at, "a take");
    const pushedOne = await send();
    pushed(w, pushedOne, "turn", true);
    delivery.turnStarted("default", "bot");
    assert.equal(w.store.messaging.delivery(pushedOne, "bot")?.turnStartedAt, at, "turnStarted");
    const read = await send();
    const queries = new Queries({
      store: w.store,
      rules: DEFAULT_RULES_SOURCE,
      sync: () => {},
      turnClock: () => fixed,
    });
    const get = queries.handlers().find(([op]) => op === "msg.get")?.[1] as (
      ctx: RequestContext,
    ) => unknown;
    get({
      conn: {} as Conn,
      caller: { kind: "seat", line: "default", name: "bot", instance },
      request: { id: "g", op: "msg.get", frame: { message_id: read } },
    } as unknown as RequestContext);
    assert.equal(w.store.messaging.delivery(read, "bot")?.turnStartedAt, at, "a read");
  });
});
