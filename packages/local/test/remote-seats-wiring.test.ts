import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { CloudLink } from "../src/cloud/cloud-link.ts";
import { RemoteFollows } from "../src/cloud/remote-follow.ts";
import { MAX_NOTICE_STREAMS, RemoteSeatNotices } from "../src/cloud/remote-notices.ts";
import {
  RemoteSeats,
  STATUS_LIST_REUSE_MS,
  STATUS_LIST_TIMEOUT_MS,
} from "../src/cloud/status-link.ts";
import type { StreamHandlers } from "../src/cloud/streams.ts";
import type { Store } from "../src/local/store/store.ts";
import { oneHub } from "./by-line.ts";
import { world } from "./world.ts";

// Seats on other devices through the local process (5.10; 4.14 as !227 gives it): status.get
// named, not among a line's own; status.follow and seat.wait on the cloud's stream; seat.wait's
// after refused; offline ending a follow.

const ME = "A".repeat(43);
const OTHER = "B".repeat(43);
const ORIGIN = "https://cloud.example.test";
const STATE = {
  state: "working",
  since: "2026-12-08T10:00:00.000Z",
  instance: "2.1",
  waiting_for: null,
  capabilities: null,
};

/** A cloud link stand-in: joined as ME; status.get and status.follow answered by the test. */
function link(deviceId: string | null = ME) {
  const streams: { params: Record<string, unknown>; h: StreamHandlers; closed: boolean }[] = [];
  const asked: unknown[] = [];
  /** What status.list answers (a reply, or an error thrown); a list of none by default. */
  let list: (() => Promise<Record<string, unknown>>) | null = null;
  let gate: Promise<void> | null = null;
  /** Opens of these seats wait until released. */
  const held = new Map<string, Promise<void>>();
  const fake = {
    start() {},
    stop() {},
    deviceId: () => deviceId,
    status: () => ({
      state: "connected",
      origin: ORIGIN,
      device_id: ME,
      problem: null,
      skew_ms: null,
      hub_followed: null,
    }),
    connect: () => "not_joined",
    request: async (op: string, params: Record<string, unknown>) => {
      asked.push([op, params]);
      if (op === "status.list") return list === null ? { id: "1", ok: true, result: [] } : list();
      return { id: "1", ok: true, result: STATE };
    },
    openStream: async (_op: string, params: Record<string, unknown>, h: StreamHandlers) => {
      const s = { params, h, closed: false };
      streams.push(s);
      if (gate !== null) await gate;
      const wait = held.get(String(params["seat"]));
      if (wait !== undefined) await wait;
      return {
        close() {
          s.closed = true;
        },
      };
    },
  };
  /** Holds the next opens until the function returned is called. */
  const hold = () => {
    let release: () => void = () => {};
    gate = new Promise((r) => {
      release = r;
    });
    return () => {
      gate = null;
      release();
    };
  };
  const holdSeat = (seat: string) => {
    let release: () => void = () => {};
    held.set(
      seat,
      new Promise((r) => {
        release = r;
      }),
    );
    return () => {
      held.delete(seat);
      release();
    };
  };
  const answerList = (f: () => Promise<Record<string, unknown>>) => {
    list = f;
  };
  return { cloud: fake as unknown as CloudLink, streams, asked, hold, holdSeat, answerList };
}

async function setup(t: TestContext, deviceId: string | null = ME) {
  const l = link(deviceId);
  const w = await world(t, { version: 1 }, { cloud: l.cloud });
  w.store.cloudLines.setJoined(["ops"]);
  w.store.cloudLines.put({
    line: "ops",
    version: 1,
    retention_days: 30,
    rulesText: JSON.stringify({ version: 1 }),
    rulesProblem: null,
    names: [
      { kind: "seat", name: "w-2", device: OTHER, holder: 2 },
      { kind: "seat", name: "w-3", device: OTHER, holder: 1 },
    ],
    subscriptions: [],
  });
  // An operator on line ops (no pid: an operator, 4.14).
  const op = await w.sb.raw();
  t.after(() => op.close());
  assert.equal((await op.helloReply({ line: "ops" }))["ok"], true);
  return { ...l, w, op };
}

// Fails if a named remote seat is not asked of the cloud and given in 4.14's shape (its holding
// device's name when the cloud gives one, remote_reason null for a state it has).
it("status.get: named, asked of the cloud", async (t) => {
  const s = await setup(t);
  const named = await s.op.request("status.get", { seat: "w-2" });
  assert.equal(named["ok"], true, JSON.stringify(named));
  const [o] = named["result"] as Record<string, unknown>[];
  assert.deepEqual(
    [o?.["seat"], o?.["state"], o?.["instance"], o?.["host"], o?.["usage"], o?.["remote_reason"]],
    ["w-2", "working", "2.1", null, [], null],
  );
  assert.equal(o?.["device_name"], null, "none given");
  assert.deepEqual(s.asked, [["status.get", { line: "ops", seat: "w-2" }]]);
});

/** status.get without a seat on line ops: the seats and their remote_reason, by name. */
async function whole(s: Awaited<ReturnType<typeof setup>>) {
  const all = await s.op.request("status.get", {});
  assert.equal(all["ok"], true, JSON.stringify(all));
  return all["result"] as Record<string, unknown>[];
}

// Fails if status.get without a seat does not give the names of other devices on a line on the
// cloud (4.14): from one status.list, not one status.get each; each with why its state is not
// known: never reported (unknown, since null), its holder gone (the cloud's lost), a source, and
// none for an unknown its device reported;
// the holding device's name kept; a name the cloud no longer gives (w-3 here) left out.
it("status.get without a seat: the whole line, in one status.list", async (t) => {
  const s = await setup(t);
  s.answerList(async () => ({
    id: "1",
    ok: true,
    result: [
      { line: "ops", seat: "w-2", ...STATE, device_name: "laptop" },
      {
        line: "ops",
        seat: "w-4",
        state: "unknown",
        since: null,
        instance: null,
        waiting_for: null,
        capabilities: null,
      },
      {
        line: "ops",
        seat: "w-5",
        state: "unknown",
        since: "2026-12-08T11:00:00.000Z",
        instance: null,
        waiting_for: null,
        capabilities: null,
        lost: true,
      },
      // Its device reported unknown itself (a seat with no session): known.
      {
        line: "ops",
        seat: "w-6",
        state: "unknown",
        since: "2026-12-08T11:00:00.000Z",
        instance: "1.1",
        waiting_for: null,
        capabilities: null,
      },
      { line: "ops", seat: "in", state: "unknown" },
    ],
  }));
  const all = await whole(s);
  assert.deepEqual(
    all.map((o) => [o["seat"], o["state"], o["remote_reason"], o["device_name"] ?? null]),
    [
      ["in", "unknown", "source", null],
      ["w-2", "working", null, "laptop"],
      ["w-4", "unknown", "not_reported", null],
      ["w-5", "unknown", "holder_offline", null],
      ["w-6", "unknown", null, null],
    ],
  );
  assert.deepEqual(s.asked, [["status.list", { line: "ops" }]], "one round trip");
  // An operator's: session_name and account there, null (4.14).
  assert.deepEqual([all[1]?.["session_name"], all[1]?.["account"]], [null, null]);
});

// Fails if status.get without a seat refuses, or lists nothing of other devices, when the cloud
// cannot be reached, refuses status.list or gives what is not one: the cache's names then,
// unknown, offline (4.14).
it("status.get without a seat, the cloud not reached: the cache's names, offline", async (t) => {
  const s = await setup(t);
  for (const answer of [
    async () => {
      throw new ProtocolError("offline", "not connected");
    },
    async () => ({ id: "1", ok: false, error: { code: "not_joined", message: "no" } }),
    async () => ({ id: "1", ok: true, result: { not: "a list" } }),
    // A name that is not one, or more names than the line could have: not taken at all.
    async () => ({ id: "1", ok: true, result: [{ line: "ops", seat: "w 2\u001b", ...STATE }] }),
    async () => ({
      id: "1",
      ok: true,
      result: Array.from({ length: 65 }, (_, i) => ({ line: "ops", seat: `n-${i}`, ...STATE })),
    }),
    // One entry that is not a state: the answer is not taken at all.
    async () => ({
      id: "1",
      ok: true,
      result: [
        { line: "ops", seat: "w-2", ...STATE },
        { line: "ops", seat: "w-3", ...STATE, state: "asleep" },
      ],
    }),
  ]) {
    s.answerList(answer);
    // Past the reuse of the last answer: each of these is asked of the cloud.
    await new Promise((r) => setTimeout(r, STATUS_LIST_REUSE_MS + 20));
    const before = s.asked.length;
    const listed = await whole(s);
    assert.equal(s.asked.length, before + 1, "asked");
    assert.deepEqual(
      listed.map((o) => [o["seat"], o["state"], o["remote_reason"]]),
      [
        ["w-2", "unknown", "offline"],
        ["w-3", "unknown", "offline"],
      ],
    );
  }
});

// Fails if status.follow of a remote seat does not go on the cloud's stream (states forwarded),
// its end (offline) does not end the local stream with that reason, or seat.wait does not
// resolve from the stream, or with after is not refused.
it("status.follow and seat.wait on the cloud's stream; after refused", async (t) => {
  const s = await setup(t);
  const opened = await s.op.request("status.follow", { seats: ["w-2"] });
  assert.equal(opened["ok"], true, JSON.stringify(opened));
  const stream = opened["id"];
  assert.deepEqual(s.streams[0]?.params, { line: "ops", seat: "w-2" });
  s.streams[0]?.h.onEvent({ event: "state", status: { ...STATE, state: "idle" } });
  const ev = await s.op.next((f) => f["stream"] === stream && f["event"] === "state");
  assert.equal((ev["status"] as Record<string, unknown>)["state"], "idle");
  s.streams[0]?.h.onEnd("offline");
  const end = await s.op.next((f) => f["stream"] === stream && f["event"] === "end");
  assert.equal(end["reason"], "offline");

  const waiting = s.op.request("seat.wait", { seat: "w-2", until: ["blocked"] });
  await new Promise((r) => setTimeout(r, 50));
  const w = s.streams.at(-1);
  w?.h.onEvent({ event: "state", status: STATE });
  w?.h.onEvent({ event: "state", status: { ...STATE, state: "blocked", waiting_for: "approval" } });
  const got = await waiting;
  assert.equal(got["ok"], true, JSON.stringify(got));
  assert.deepEqual(
    [
      (got["result"] as Record<string, unknown>)["state"],
      (got["result"] as Record<string, unknown>)["waiting_for"],
    ],
    ["blocked", "approval"],
  );
  assert.equal(w?.closed, true, "the stream closed once met");
  const after = await s.op.request("seat.wait", {
    seat: "w-2",
    until: ["idle"],
    after: "01JDZ3K8Q2V7W5M9T4N6B1C0XA",
  });
  assert.equal((after["error"] as Record<string, unknown>)["code"], "not_allowed");
});

// Fails if a local follow closed while the cloud's stream was opening leaves that stream open
// (a dead follower holding one of the 64), or a wait whose caller's connection closes does not
// close it.
it("closed while opening, or the waiter gone: the cloud's stream closed", async (t) => {
  const s = await setup(t);
  const release = s.hold();
  s.op.write(`${JSON.stringify({ id: "f1", op: "status.follow", seats: ["w-2"] })}\n`);
  for (let i = 0; i < 100 && s.streams.length === 0; i++)
    await new Promise((r) => setTimeout(r, 10));
  s.op.close();
  release();
  for (let i = 0; i < 100 && !s.streams[0]?.closed; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.streams[0]?.closed, true, "the follow's stream");

  const op2 = await s.w.sb.raw();
  t.after(() => op2.close());
  assert.equal((await op2.helloReply({ line: "ops" }))["ok"], true);
  op2.write(`${JSON.stringify({ id: "w1", op: "seat.wait", seat: "w-2", until: ["idle"] })}\n`);
  for (let i = 0; i < 100 && s.streams.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  op2.close();
  for (let i = 0; i < 100 && !s.streams[1]?.closed; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.streams[1]?.closed, true, "the wait's stream");
});

// Fails if, not joined (no device id), a seat in the cache is taken for another device's and
// asked of the cloud.
it("no device id: no seat is another device's", async (t) => {
  const s = await setup(t, null);
  const r = await s.op.request("status.get", { seat: "w-2" });
  assert.equal((r["error"] as Record<string, unknown> | undefined)?.["code"], "not_found");
  assert.deepEqual(s.asked, [], "the cloud not asked");
});

// Fails if a remote seat's stream that opens after the local follow ended (another remote seat
// of it ended first) is left open: its stop must run at once, or it holds one of the 64.
it("one remote seat ends while another's stream opens: that one closed once open", async (t) => {
  const s = await setup(t);
  const release = s.holdSeat("w-3");
  s.op.write(`${JSON.stringify({ id: "f2", op: "status.follow", seats: ["w-2", "w-3"] })}\n`);
  for (let i = 0; i < 100 && s.streams.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.streams.length, 2);
  // w-2's stream ends: the local follow ends with it, while w-3's is still opening.
  s.streams[0]?.h.onEnd("released");
  // Its reply waits for the opens: the end goes out after it.
  release();
  const end = await s.op.next((f) => f["stream"] === "f2" && f["event"] === "end");
  assert.equal(end["reason"], "released");
  for (let i = 0; i < 100 && !s.streams[1]?.closed; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.streams[1]?.closed, true, "w-3's stream closed once it opened");
});

/** As setup, with the internal follows the cloud parts give (RemoteSeatNotices, 4.14 + 5.10). */
async function setupWhole(t: TestContext) {
  const l = link();
  const holder: { store: Store | null } = { store: null };
  const lines = {
    joined: () => holder.store?.cloudLines.joined() ?? [],
    get: (line: string) => holder.store?.cloudLines.get(line) ?? null,
  };
  const follows = new RemoteFollows({ link: l.cloud, log: () => {} });
  const remote = {
    seats: new RemoteSeats({ lines, deviceId: () => ME, channel: l.cloud }),
    follows,
    notices: new RemoteSeatNotices({
      lines,
      deviceId: () => ME,
      subscriptions: () => [],
      follow: (line, seat, listener) => follows.follow(line, seat, listener),
      log: () => {},
    }),
  };
  const hubs = oneHub(
    { cloud: l.cloud, remote },
    {
      hubOf: (line) => holder.store?.cloudLines.hubOf(line) ?? null,
    },
  );
  const w = await world(t, { version: 1 }, { cloud: l.cloud, hubs, remote: hubs.remote });
  holder.store = w.store;
  const snapshot = (
    names: {
      kind: "seat" | "source";
      name: string;
      device: string;
      holder?: number;
      user?: string;
    }[],
  ) =>
    w.store.cloudLines.put({
      line: "ops",
      version: Math.random(),
      retention_days: 30,
      rulesText: JSON.stringify({ version: 1 }),
      rulesProblem: null,
      names: names.map((n) => ({ holder: 1, ...n })),
      subscriptions: [],
    });
  w.store.cloudLines.setJoined(["ops"]);
  snapshot([
    { kind: "seat", name: "w-2", device: OTHER },
    { kind: "seat", name: "w-3", device: OTHER },
  ]);
  const op = await w.sb.raw();
  t.after(() => op.close());
  assert.equal((await op.helloReply({ line: "ops" }))["ok"], true);
  return { ...l, w, op, snapshot, notices: remote.notices };
}

/** `state:<seat>:<state>`, `gone:<seat>:<reason>`, `synced` for a stream's events. */
const show = (f: Record<string, unknown>) => {
  const st = f["status"] as Record<string, unknown> | undefined;
  if (f["event"] === "state") return `state:${st?.["seat"]}:${st?.["state"]}`;
  if (f["event"] === "gone") return `gone:${f["seat"]}:${f["reason"]}`;
  return String(f["event"]);
};

// Fails if a whole-line follow on a line on the cloud leaves out the seats and sources of other
// devices, does not give unknown until a remote seat's stream gives a state (a source only
// unknown), misses a state from the cloud's stream, does not give unknown again when that
// stream ends (offline) while keeping the stream open, does not follow the names of a new
// snapshot (gone released, new ones), or does not say not_joined when this device leaves.
it("status.follow of a whole line: the other devices' names, on the shared streams", async (t) => {
  const s = await setupWhole(t);
  const opened = await s.op.request("status.follow", {});
  assert.equal(opened["ok"], true, JSON.stringify(opened));
  const id = opened["id"];
  const next = async () => show(await s.op.next((f) => f["stream"] === id));
  assert.deepEqual(
    [await next(), await next(), await next()],
    ["state:w-2:unknown", "state:w-3:unknown", "synced"],
  );
  for (let i = 0; i < 100 && s.streams.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(
    s.streams.map((x) => x.params),
    [
      { line: "ops", seat: "w-2" },
      { line: "ops", seat: "w-3" },
    ],
  );
  s.streams[0]?.h.onEvent({ event: "state", status: STATE });
  assert.equal(await next(), "state:w-2:working");
  s.streams[0]?.h.onEnd("offline");
  assert.equal(await next(), "state:w-2:unknown");
  s.snapshot([
    { kind: "seat", name: "w-2", device: OTHER },
    { kind: "seat", name: "w-4", device: OTHER },
    { kind: "source", name: "gh", device: OTHER },
  ]);
  const changed = [await next(), await next(), await next()];
  assert.deepEqual(changed, ["gone:w-3:released", "state:w-4:unknown", "state:gh:unknown"]);
  assert.equal(s.streams[1]?.closed, true, "w-3 no longer followed");
  // w-2 released and registered again (another holder code) between two pulls: gone, then new.
  s.snapshot([
    { kind: "seat", name: "w-2", device: OTHER, holder: 2 },
    { kind: "seat", name: "w-4", device: OTHER },
    { kind: "source", name: "gh", device: OTHER },
  ]);
  assert.deepEqual([await next(), await next()], ["gone:w-2:released", "state:w-2:unknown"]);
  s.w.store.cloudLines.setJoined([]);
  const left = [await next(), await next(), await next()].sort();
  assert.deepEqual(left, ["gone:gh:not_joined", "gone:w-2:not_joined", "gone:w-4:not_joined"]);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.op.pendingFrames(), 0, "the stream stays open: no end");
});

// Fails if the remote seats of a whole-line follow do not share the internal budget with the
// synthesized $sys.seat: over it, a seat is listed as dropped and given unknown without a
// stream; a slot freed, it is followed.
it("status.follow of a whole line: over the internal budget, unknown and listed", async (t) => {
  const s = await setupWhole(t);
  const names = [];
  for (let i = 0; i < MAX_NOTICE_STREAMS + 1; i++) {
    names.push({ kind: "seat" as const, name: `r-${String(i).padStart(2, "0")}`, device: OTHER });
  }
  s.snapshot(names);
  const opened = await s.op.request("status.follow", {});
  const id = opened["id"];
  await s.op.next((f) => f["stream"] === id && f["event"] === "synced");
  for (let i = 0; i < 100 && s.streams.length < MAX_NOTICE_STREAMS; i++)
    await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.streams.length, MAX_NOTICE_STREAMS, "no more streams than the budget");
  assert.deepEqual(s.notices.dropped(), [{ line: "ops", seat: `r-${MAX_NOTICE_STREAMS}` }]);
  // One goes: its slot is the left out one's.
  s.snapshot(names.slice(1));
  await s.op.next((f) => f["stream"] === id && f["event"] === "gone");
  for (let i = 0; i < 100 && s.streams.length < MAX_NOTICE_STREAMS + 1; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(s.streams.at(-1)?.params, { line: "ops", seat: `r-${MAX_NOTICE_STREAMS}` });
  assert.deepEqual(s.notices.dropped(), []);
});

// Fails if closing a whole-line follow leaves its remote seats watched: their cloud streams open,
// counted among the internal ones (the close must stop watching each).
it("status.follow of a whole line closed: its remote streams closed", async (t) => {
  const s = await setupWhole(t);
  const opened = await s.op.request("status.follow", {});
  const id = opened["id"];
  await s.op.next((f) => f["stream"] === id && f["event"] === "synced");
  for (let i = 0; i < 100 && s.streams.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.notices.following, 2);
  assert.equal((await s.op.request("stream.close", { stream: id }))["ok"], true);
  for (let i = 0; i < 100 && s.notices.following > 0; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.notices.following, 0);
  assert.ok(
    s.streams.every((x) => x.closed),
    "every remote stream closed",
  );
});

// Fails if status.list not answering in time leaves status.get waiting (offline after
// STATUS_LIST_TIMEOUT_MS, 5 s), or the wait is anything but that.
it("status.list not answering in time: the cache's names, offline", async () => {
  let fire: (() => void) | null = null;
  let after = 0;
  const seats = new RemoteSeats({
    lines: {
      joined: () => ["ops"],
      get: () => ({ names: [{ kind: "seat", name: "w-2", device: OTHER, holder: 2 }] }),
    },
    deviceId: () => ME,
    channel: { request: () => new Promise(() => {}) },
    setTimer: (fn, ms) => {
      fire = fn;
      after = ms;
      return () => {};
    },
  });
  const listed = seats.list("ops");
  await new Promise((r) => setImmediate(r));
  assert.equal(after, STATUS_LIST_TIMEOUT_MS);
  assert.equal(STATUS_LIST_TIMEOUT_MS, 5_000);
  (fire as unknown as () => void)();
  // Answered once the wait is up, not later (a wait that never ends fails here, not by timeout).
  const late = new Promise<"late">((r) => setTimeout(() => r("late"), 1_000).unref());
  const got = await Promise.race([listed, late]);
  assert.notEqual(got, "late", "listed once the wait was up");
  assert.deepEqual(
    (got as Awaited<typeof listed>).map((o) => [o.seat, o.state, o.remote_reason]),
    [["w-2", "unknown", "offline"]],
  );
  // Not a line taken part in, or no device: nothing.
  const none = new RemoteSeats({
    lines: { joined: () => [], get: () => null },
    deviceId: () => ME,
    channel: { request: async () => ({ ok: true, result: [] }) },
  });
  assert.deepEqual(await none.list("ops"), []);
});

// Fails if a name given twice is listed twice, status.lists of a line asked meanwhile are not
// one, an answer is not used again within STATUS_LIST_REUSE_MS (1 s: sessions poll status), or
// is used again after it.
it("status.list: one per line at a time, used again for a second; a name once", async () => {
  let asked = 0;
  let clock = 1_000_000;
  let answer: (v: Record<string, unknown>) => void = () => {};
  const seats = new RemoteSeats({
    lines: {
      joined: () => ["ops"],
      get: () => ({ names: [{ kind: "seat", name: "w-2", device: OTHER, holder: 2 }] }),
    },
    deviceId: () => ME,
    channel: {
      request: () => {
        asked++;
        return new Promise((r) => {
          answer = r;
        });
      },
    },
    now: () => clock,
  });
  const a = seats.list("ops");
  const b = seats.list("ops");
  await new Promise((r) => setImmediate(r));
  assert.equal(asked, 1, "one asked for both");
  answer({
    ok: true,
    result: [
      { line: "ops", seat: "w-2", ...STATE },
      { line: "ops", seat: "w-2", ...STATE, state: "idle" },
    ],
  });
  assert.deepEqual(
    (await a).map((o) => [o.seat, o.state]),
    [["w-2", "working"]],
    "the first of a name given twice",
  );
  assert.deepEqual(await b, await a);
  clock += STATUS_LIST_REUSE_MS - 1;
  await seats.list("ops");
  assert.equal(asked, 1, "used again within the second");
  assert.equal(STATUS_LIST_REUSE_MS, 1_000);
  clock += 1;
  const c = seats.list("ops");
  await new Promise((r) => setImmediate(r));
  assert.equal(asked, 2, "asked again after it");
  answer({ ok: true, result: [] });
  assert.deepEqual(await c, []);
});

/** Whose the seats of a list or an event are, by name (4.14 `user`). */
const whose = (objects: unknown) =>
  Object.fromEntries(
    (objects as { seat: string; user?: unknown }[]).map((o) => [
      o.seat,
      "user" in o ? o.user : "no such field",
    ]),
  );

// Fails if a seat of another person is taken for one's own, or one's own for another's, whichever
// way its state is asked for (#1100); if one whose user the hub does not say (an earlier one, or a
// name not pulled yet) is guessed at; or a local line's seats are given a user.
it("whose a seat is: by the names pulled, this device's own by its user", async (t) => {
  const s = await setupWhole(t);
  const lines = s.w.store.cloudLines;
  lines.claim(ORIGIN, ME);
  lines.setSelfUser("lan:joseph");
  lines.setJoined(["ops"]);
  // "dev" is here, and not among the hub's names yet: this user's all the same.
  const { identities } = s.w.store;
  identities.holderOf = () => 1;
  const caps = { push: [], take: [], confirms: false };
  const none = { host: null, sessionId: null, hostPid: null, hostStart: null };
  for (const [line, seat] of [
    ["ops", "dev"],
    ["default", "solo"],
  ] as const) {
    identities.newInstance(line, seat, "operator", caps, { ...none });
  }
  const names = (user?: string) =>
    [
      { kind: "seat", name: "alice-qa", device: OTHER, user: "lan:alice" },
      { kind: "seat", name: "laptop-1", device: OTHER, user: "lan:joseph" },
      { kind: "seat", name: "w-2", device: OTHER, ...(user === undefined ? {} : { user }) },
    ] as const;
  s.snapshot([...names()]);
  const known = { "alice-qa": "lan:alice", dev: "lan:joseph", "laptop-1": "lan:joseph" };
  const state = (seat: string) => ({ line: "ops", seat, ...STATE });
  s.answerList(async () => ({
    ...{ id: "1", ok: true },
    // "new" is there, and not among the names yet.
    result: ["alice-qa", "laptop-1", "new", "w-2"].map(state),
  }));
  const all = await s.op.request("status.get", {});
  assert.deepEqual(whose(all["result"]), { ...known, new: null, "w-2": null });
  const one = await s.op.request("status.get", { seat: "alice-qa" });
  assert.deepEqual(whose(one["result"]), { "alice-qa": "lan:alice" });

  const waiting = s.op.request("seat.wait", { seat: "alice-qa", until: ["working"] });
  await new Promise((r) => setTimeout(r, 50));
  s.streams.at(-1)?.h.onEvent({ event: "state", status: STATE });
  assert.deepEqual(whose([(await waiting)["result"]]), { "alice-qa": "lan:alice" });

  const followed = await s.op.request("status.follow", {});
  const first: unknown[] = [];
  for (;;) {
    const f = await s.op.next((x) => x["stream"] === followed["id"]);
    if (f["event"] === "synced") break;
    first.push(f["status"]);
  }
  assert.deepEqual(whose(first), { ...known, "w-2": null });
  // The hub says it later: an event, of that seat alone.
  s.snapshot([...names("lan:bob")]);
  const told = await s.op.next((x) => x["stream"] === followed["id"]);
  assert.deepEqual(whose([told["status"]]), { "w-2": "lan:bob" });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.op.pendingFrames(), 0, "nothing of the others");

  const alone = await s.w.sb.raw();
  t.after(() => alone.close());
  await alone.helloReply({ line: "default" });
  const solo = await alone.request("status.get", {});
  assert.deepEqual(whose(solo["result"]), { solo: null });

  // Another registration, its hello not heard yet: never the user of the one before.
  lines.claim("https://other.example.test", OTHER);
  assert.equal(lines.selfUser(), null);
});
