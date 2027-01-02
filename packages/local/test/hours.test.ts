import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { NO_PARTIES } from "@fluxvita/batolin-protocol/rules.ts";
import { type Batch, Delivery } from "../src/local/delivery.ts";
import type { Notice } from "../src/local/format.ts";
import { type HoursNow, isOthers, LocalHours } from "../src/local/hours.ts";
import type { StoredMessage } from "../src/local/store/store.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { closedAt, DAYS, type Span } from "../src/protocol/hours.ts";
import { type Hours, noHours, readHours } from "../src/protocol/hours-set.ts";
import { assertNotRoot, type RawConn, sleep, until } from "./helpers.ts";
import { ALICE, BOB, relayed, serve } from "./shared-line.ts";
import { ok } from "./world.ts";

assertNotRoot();

// The hours in which a computer takes no work (4.6 item 6, 4.10, 4.13, decision 0061).

const NIGHT = { days: DAYS, from: "22:00", to: "08:00" };
const at = (iso: string) => Date.parse(iso);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString().slice(5, 16));

// Fails if what is kept of the hours is not read as written, a day is taken twice or out of order,
// or what is not understood takes the rest with it, or is not told of: its person counts on it.
it("read part by part: what is not understood is said, and the rest is in effect", () => {
  const span = { days: ["sun", "mon", "mon"], from: "22:00", to: "08:00" };
  const read = { days: ["mon", "sun"], from: "22:00", to: "08:00" };
  const seat = { line: "team", seat: "ci", closed: [span] };
  const all = { closed: [span], own_seats: true, tell_others: true, seats: [seat] };
  const hours = {
    ...{ closed: [read], own_seats: true, sources: null, tell_others: true },
    seats: [{ ...seat, closed: [read] }],
  };
  assert.deepEqual(readHours(all), { hours, ignored: [] });
  assert.deepEqual(readHours({}), { hours: noHours(), ignored: [] });
  const wrong: [object, RegExp][] = [
    [{ closed: [span, { ...span, from: "24:00" }] }, /"from":"24:00"/],
    [{ closed: [span, { ...span, to: "8:00" }] }, /"to":"8:00"/],
    [{ closed: [span, { ...span, to: "22:00" }] }, /"to":"22:00"/],
    [{ closed: [span, { ...span, days: [] }] }, /"days":\[\]/],
    [{ closed: [span, { ...span, days: ["monday"] }] }, /monday/],
    [{ closed: [span, { ...span, every: 2 }] }, /"every":2/],
    [{ closed: [span, null] }, /^\{"closed":\[null\]\}$/],
    [{ later: true }, /^\{"later":true\}$/],
    [{ seats: [seat, seat] }, /"seat":"ci"/],
    [{ seats: [seat, { ...seat, seat: "C I" }] }, /"C I"/],
    [{ seats: [{ ...seat, closed: [span, 1] }] }, /^\{"line":"team","seat":"ci","closed":\[1\]\}$/],
    [{ seats: [{ ...seat, until: 1 }] }, /"until":1/],
  ];
  for (const [more, says] of wrong) {
    const r = readHours({ ...all, ...more });
    assert.deepEqual(r.hours, hours, JSON.stringify(more));
    assert.equal(r.ignored.length, 1, r.ignored.join("\n"));
    assert.match(r.ignored[0] ?? "", says);
  }
  assert.deepEqual(readHours({ ...all, own_seats: "yes" }).ignored, ['{"own_seats":"yes"}']);
  for (const sources of [true, false]) {
    assert.deepEqual(readHours({ ...all, sources }), { hours: { ...hours, sources }, ignored: [] });
  }
  assert.deepEqual(readHours({ ...all, sources: 1 }), { hours, ignored: ['{"sources":1}'] });
  const many = readHours({ closed: Array.from({ length: 34 }, () => span) });
  assert.deepEqual([many.hours.closed.length, many.ignored.length], [32, 2]);
  for (const none of ["{", null, [], 3]) assert.equal(readHours(none).ignored.length, 1);
});

describe("the judgement", () => {
  function rig(hours: Partial<Hours> = {}, start = "2026-12-29T12:00:00Z") {
    let clock = at(start);
    let kept: HoursNow | null = null;
    const h: Hours = { ...noHours(), closed: [NIGHT], ...hours };
    const local = new LocalHours({
      hours: () => h,
      kept: {
        get: () => kept,
        set: (now) => {
          kept = now;
        },
      },
      parties: () => ({ collaborators: [{ user: BOB, prefix: "b-" }] }),
      now: () => clock,
      zone: () => "UTC",
    });
    const is = () => {
      const { closed, until, why } = local.computer();
      return [closed, iso(until), why];
    };
    const seat = (name: string) => {
      const { closed, until } = local.of("ops", name);
      return [closed, iso(until)];
    };
    const go = (to: string) => {
      clock = at(to);
    };
    return { local, h, is, seat, go, kept: () => kept };
  }

  // Fails if what is set for now does not go over the usual hours, does not end by itself, or is
  // said to end when the usual hours go on just as they were.
  it("for now, over the usual, and as usual again by itself", () => {
    const r = rig();
    assert.deepEqual(r.is(), [false, "12-29T22:00", null]);
    r.local.setNow("closed");
    assert.deepEqual(r.is(), [true, "12-30T08:00", "now"], "up to when they next take work");
    r.go("2026-12-30T08:00:00Z");
    assert.deepEqual(r.is(), [false, "12-30T22:00", null]);
    r.local.setNow("closed", at("2026-12-30T23:00:00Z"));
    assert.deepEqual(r.is(), [true, "12-31T08:00", "now"], "the usual go on from there");
    r.local.setNow("normal");
    assert.deepEqual(r.is(), [false, "12-30T22:00", null]);
    r.go("2026-12-30T23:30:00Z");
    assert.deepEqual(r.is(), [true, "12-31T08:00", "spans"]);
    r.local.setNow("open");
    assert.deepEqual(r.is(), [false, "12-31T22:00", "now"]);
    r.local.setNow("open", at("2026-12-31T01:00:00Z"));
    assert.deepEqual(r.is(), [false, "12-31T01:00", "now"]);
    r.go("2026-12-31T01:00:00Z");
    assert.deepEqual(r.is(), [true, "12-31T08:00", "spans"]);
  });

  // Fails if with no usual hours what is closed for now ends, or `open` is kept as something set.
  it("with no usual hours: until it is changed back", () => {
    const r = rig({ closed: [] });
    r.local.setNow("open");
    assert.equal(r.kept(), null);
    r.local.setNow("closed");
    assert.deepEqual(r.is(), [true, null, "now"]);
    assert.deepEqual(r.seat("dev"), [true, null]);
    r.local.setNow("normal");
    assert.deepEqual(r.is(), [false, null, null]);
  });

  // Fails if a seat's own hours go for another, do not add to the computer's, or it is said to take
  // work at the end of the one while the other goes on.
  it("a seat's own hours, besides the computer's", () => {
    const own = { days: DAYS, from: "06:00", to: "10:00" };
    const r = rig({ seats: [{ line: "ops", seat: "ci", closed: [own] }] }, "2026-12-29T23:00:00Z");
    assert.deepEqual(r.seat("ci"), [true, "12-30T10:00"]);
    assert.deepEqual(r.seat("dev"), [true, "12-30T08:00"]);
    r.go("2026-12-30T09:00:00Z");
    assert.deepEqual(r.seat("ci"), [true, "12-30T10:00"]);
    assert.deepEqual(r.seat("dev"), [false, "12-30T22:00"]);
    assert.deepEqual(r.is(), [false, "12-30T22:00", null]);
    r.go("2026-12-30T11:00:00Z");
    assert.deepEqual(r.seat("ci"), [false, "12-30T22:00"]);
  });

  // Fails if one's own are held back unasked, or, asked for, anything but the person's own word and
  // batolin's own notices goes in; or batolin starts seats then, or none by the usual hours alone.
  it("whose messages wait", () => {
    const holds = (r: ReturnType<typeof rig>) =>
      (["seat:orch", "source:gh", "person:corp:alice", "system", "system:b-two"] as const).filter(
        (s) => r.local.holds("ops", "dev", s),
      );
    const night = "2026-12-29T23:00:00Z";
    const usual = rig({}, night);
    assert.deepEqual(holds(usual), ["system:b-two"]);
    assert.equal(usual.local.startsNone("ops", "dev"), false);
    const all = rig({ own_seats: true }, night);
    assert.deepEqual(holds(all), ["seat:orch", "source:gh", "system:b-two"]);
    assert.equal(all.local.startsNone("ops", "dev"), true);
    all.go("2026-12-30T12:00:00Z");
    assert.deepEqual(holds(all), []);
    assert.equal(all.local.startsNone("ops", "dev"), false);
  });

  // Fails if one's own sources are not held back alone, or not let through alone; if another's
  // source is let through with them, or a seat is started, or not, by what is said of sources.
  it("one's own sources, apart from one's own seats", () => {
    const night = "2026-12-29T23:00:00Z";
    const from = ["seat:orch", "source:gh", "source:b-gh", "person:corp:alice"] as const;
    for (const [own_seats, sources, held] of [
      [false, true, ["source:gh", "source:b-gh"]],
      [true, false, ["seat:orch", "source:b-gh"]],
      [false, false, ["source:b-gh"]],
    ] as const) {
      const r = rig({ own_seats, sources }, night);
      assert.deepEqual(
        from.filter((s) => r.local.holds("ops", "dev", s)),
        held,
        `own_seats ${own_seats}, sources ${sources}`,
      );
      assert.equal(r.local.startsNone("ops", "dev"), own_seats);
    }
  });

  // Fails if another user's seat, source or person is taken for the owner's, or the other way.
  it("whose a sender is", () => {
    const parties = { collaborators: [{ user: BOB, prefix: "b-" }] };
    const others = (sender: Parameters<typeof isOthers>[0], seat = "a-dev", self = ALICE) =>
      isOthers(sender, seat, parties, self);
    assert.equal(others("seat:b-two"), true);
    assert.equal(others("source:b-gh"), true);
    assert.equal(others("seat:a-far"), false);
    assert.equal(others("source:gh"), false);
    assert.equal(others("seat:a-far", "b-dev", BOB), true, "on the collaborator's computer");
    assert.equal(others("seat:b-two", "b-dev", BOB), false);
    assert.equal(others(`person:${ALICE}`), false);
    assert.equal(others(`person:${BOB}`), true);
    assert.equal(others("system"), false);
  });

  // Fails if nobody is told when the hours begin or end, or at what is set for now; or is told each
  // time the clock is only looked at.
  it("says so once when it changes", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const r = rig({}, "2026-12-29T21:58:30Z");
    let told = 0;
    r.local.onChange(() => {
      told += 1;
    });
    r.local.start();
    r.go("2026-12-29T21:59:30Z");
    t.mock.timers.tick(60_000);
    assert.equal(told, 0);
    r.go("2026-12-29T22:00:00Z");
    t.mock.timers.tick(30_000);
    assert.equal(told, 1, "at that moment, not at the next minute");
    // It slept: hours gone while the timer did not run.
    r.go("2026-12-30T09:00:00Z");
    t.mock.timers.tick(60_000);
    assert.equal(told, 2);
    r.local.setNow("closed");
    assert.equal(told, 3);
    r.local.stop();
    r.go("2026-12-31T09:00:00Z");
    t.mock.timers.tick(600_000);
    assert.equal(told, 3);
  });
});

/** Alice's: every seat of Bob's may write to her a-dev, and wake it; ten messages fill a queue. */
const RULES = {
  version: 3,
  grants: [{ user: BOB }],
  open: [
    { from: { user: BOB, match: [{ prefix: "b-" }] }, to: { match: ["a-dev"] }, deliver: "turn" },
    { from: { match: [{ prefix: "a-" }] }, to: { user: BOB, match: [{ prefix: "b-" }] } },
  ],
  limits: { queue_messages: 10 },
};

const STATES = ["b-two", "a-far"].map((n) => ({ seat: "a-dev", subject: `$sys.seat.${n}` }));

describe("the computer's hours and a seat's own together", () => {
  const hhmm = (m: number) =>
    `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const judge = (usual: Span[], own: Span[], clock: () => number, set: HoursNow | null = null) =>
    new LocalHours({
      hours: () => ({
        ...noHours(),
        closed: usual,
        seats: [{ line: "team", seat: "ci", closed: own }],
      }),
      kept: { get: () => set, set: () => {} },
      parties: () => NO_PARTIES,
      now: clock,
      zone: () => "Asia/Shanghai",
    });

  // Fails if the local process stands still over hours that leave no gap: as many spans as there may
  // be, asked for each second and by every message of a full queue (it took 6 s, once a second).
  it("no gap between them: no change to come, and soon worked out", () => {
    const part = (n: number) => ({ days: DAYS, from: hhmm(n * 22), to: hhmm((n + 1) * 22) });
    const all = Array.from({ length: 64 }, (_, n) => part(n));
    all[63] = { days: DAYS, from: hhmm(63 * 22), to: "00:00" };
    let now = at("2026-12-29T12:00:00Z");
    const h = judge(all.slice(0, 32), all.slice(32), () => now);
    const began = performance.now();
    for (let second = 0; second < 60; second += 1) {
      for (let n = 0; n < 100; n += 1) {
        assert.deepEqual(h.of("team", "ci"), { closed: true, until: null });
      }
      now += 1000;
    }
    assert.ok(performance.now() - began < 2_000);
  });

  // Fails if the answer kept is that of the zone the computer was in before: who travels would have
  // the hours of the place they left.
  it("asked again once the computer is in another zone", () => {
    let now = at("2026-12-29T15:00:00Z");
    let zone = "Asia/Shanghai";
    const h = new LocalHours({
      hours: () => ({ ...noHours(), closed: [NIGHT] }),
      kept: { get: () => null, set: () => {} },
      parties: () => NO_PARTIES,
      now: () => now,
      zone: () => zone,
    });
    assert.deepEqual(h.of("team", "ci"), { closed: true, until: at("2026-12-30T00:00:00Z") });
    zone = "Europe/Paris";
    now += 1000;
    assert.deepEqual(h.of("team", "ci"), { closed: false, until: at("2026-12-29T21:00:00Z") });
  });

  // Fails if, with any two lists of spans and anything set for now over the computer's, it is not as
  // each of them has it by itself, or changes at another moment than it says.
  it("as each has it by itself, and until when", () => {
    let seed = 7;
    const some = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return Math.floor((seed / 2 ** 31) * n);
    };
    const spans = () =>
      Array.from({ length: some(4) }, (): Span => {
        const from = some(48) * 30;
        const days = DAYS.filter(() => some(3) > 0);
        const to = hhmm((from + 30 + some(40) * 30) % 1440);
        return { days: days.length === 0 ? ["mon"] : days, from: hhmm(from), to };
      }).filter((s) => s.from !== s.to);
    const quarter = 15 * 60_000;
    for (let n = 0; n < 40; n += 1) {
      const [usual, own] = [spans(), spans()];
      const now = at("2026-12-29T00:10:00Z") + some(600) * quarter;
      const state = (["closed", "open", null] as const)[n % 3] ?? null;
      const until = some(4) === 0 ? null : now + (1 + some(400)) * quarter;
      const set = state === null ? null : { state, until };
      const alone = (list: Span[], ms: number) => closedAt(list, ms, "Asia/Shanghai").closed;
      const plain = (ms: number) =>
        alone(own, ms) ||
        (set !== null && (set.until === null || ms < set.until)
          ? set.state === "closed"
          : alone(usual, ms));
      const is = judge(usual, own, () => now, set).of("team", "ci");
      const said = JSON.stringify({ usual, own, now, set, is });
      assert.equal(is.closed, plain(now), said);
      let next: number | null = null;
      for (let ms = now; ms < now + 6 * 24 * 3600_000 && next === null; ms += quarter) {
        if (plain(ms) !== is.closed) next = ms;
      }
      if (next === null) assert.ok(is.until === null || is.until >= now + 5 * 24 * 3600_000, said);
      else {
        assert.ok(is.until !== null && is.until <= next && is.until > next - quarter, said);
      }
    }
  });
});

describe("on the owner's computer", () => {
  async function rig(
    t: TestContext,
    hours: object = {},
    capabilities?: Capabilities,
    limits: object = RULES.limits,
  ) {
    const s = await serve(t, {
      role: "owner",
      rules: { ...RULES, limits },
      others: ["b-three"],
      hours,
      subscriptions: STATES,
    });
    const dev = await s.seat("a-dev", capabilities);
    let n = 0;
    const id = () => `01HZZZZZZZZZZZZZZZZZ${String(++n).padStart(6, "0")}`;
    const messages = s.local.messages;
    const clock = s.local.hours;
    assert.ok(messages && clock);
    /** From a seat elsewhere, by the relay; the code it was refused with, or null. */
    const from = (name: string, more: Partial<StoredMessage> = {}) => {
      const m = { ...relayed(name, id(), "seat.a-dev", "turn"), body: name, ...more };
      return messages.receiveRelayed(m, ["a-dev"], Date.now(), () => true)[0]?.reason ?? null;
    };
    const person = () => from("", { from: { kind: "person", user: ALICE }, body: "alice" });
    const take = async (conn: RawConn = dev, where = "turn_start") => {
      const r = ok(await conn.request("inbox.take", { at: where }));
      return (r["batches"] as { text: string }[]).map((b) => b.text).join("\n");
    };
    return { ...s, dev, from, person, take, clock, messages };
  }

  // Fails if what another user's seat sent is given to a turn, wakes the session, or goes along
  // with what may; if one's own waits; or if what waited does not go once the hours are over.
  it("another's messages wait, and go together afterwards", async (t) => {
    const r = await rig(t);
    r.clock.setNow("closed");
    assert.equal(r.from("b-two", { body: "one of b-two" }), null);
    assert.equal(r.from("b-three", { body: "one of b-three", urgent: true }), null);
    assert.equal(await r.take(r.dev, "idle"), "");
    assert.equal(await r.take(), "");
    assert.equal(r.from("a-far", { body: "one of a-far" }), null);
    assert.equal(r.person(), null);
    const goes = await r.take();
    assert.match(goes, /one of a-far/);
    assert.match(goes, /alice/);
    assert.doesNotMatch(goes, /b-two|b-three/);
    r.clock.setNow("normal");
    const after = await r.take();
    assert.match(after, /one of b-two/);
    assert.match(after, /one of b-three/);
  });

  // Fails if a session that waits for messages is not given what waited once the hours are over,
  // but only when its wait ends.
  it("goes by itself once they are over: to one that waits", async (t) => {
    const r = await rig(t);
    r.clock.setNow("closed");
    r.from("b-two", { body: "one of b-two" });
    const waits = r.dev.request("inbox.take", { at: "idle", wait_ms: 20_000 });
    await sleep(200);
    const began = Date.now();
    r.clock.setNow("normal");
    const got = ok(await waits)["batches"] as { text: string }[];
    assert.ok(Date.now() - began < 10_000);
    assert.match(got[0]?.text ?? "", /one of b-two/);
  });

  // Fails if it is pushed in those hours, or not by itself, all of it at once, when they are over.
  it("goes by itself once they are over: pushed", async (t) => {
    const r = await rig(t, {}, { push: ["now", "turn"], take: [], confirms: false });
    const pushed: Batch[] = [];
    const d = new Delivery({
      ...{ store: r.store, messages: r.messages, hours: r.clock, stateOf: () => "idle" },
      gather: { idle: 0, busy: 0 },
      port: {
        push: async (_line, _seat, batch) => {
          pushed.push(batch);
          return true;
        },
      },
    });
    t.after(() => d.stop());
    r.clock.onChange(() => d.hoursChanged());
    r.clock.setNow("closed");
    for (const name of ["b-two", "b-three"]) r.from(name);
    d.queued("ops", ["a-dev"]);
    await sleep(200);
    assert.equal(pushed.length, 0);
    r.person();
    d.queued("ops", ["a-dev"]);
    await until(() => pushed.length === 1, 5_000);
    assert.match(pushed[0]?.text ?? "", /alice/);
    assert.doesNotMatch(pushed[0]?.text ?? "", /b-two|b-three/, "not with it either");
    r.clock.setNow("normal");
    await until(() => pushed.length === 2, 5_000);
    assert.equal(pushed[1]?.ids.length, 2, "together");
  });

  // Fails if with --own-seats one's own seats still go in, or the person's own word does not.
  it("one's own as well, where that is asked for", async (t) => {
    const r = await rig(t, { closed: [], own_seats: true });
    r.clock.setNow("closed");
    r.from("a-far", { body: "one of a-far" });
    assert.equal(await r.take(), "");
    r.person();
    const goes = await r.take();
    assert.match(goes, /alice/);
    assert.doesNotMatch(goes, /a-far/);
  });

  // Fails if several seats of another user's together fill the queue, so that neither the owner's
  // own seats nor their person get in: in the hours without work, or with nobody taking any.
  it("another's together hold half of a queue at most", async (t) => {
    for (const closed of [true, false]) {
      const r = await rig(t);
      if (closed) r.clock.setNow("closed");
      const sent = (name: string) => Array.from({ length: 4 }, () => r.from(name));
      // One's own first: they take nothing of the half that is others'.
      assert.deepEqual([r.from("a-far"), r.from("a-far")], [null, null]);
      assert.deepEqual(sent("b-two"), [null, null, null, null]);
      assert.deepEqual(sent("b-three"), [null, "queue_full", "queue_full", "queue_full"]);
      assert.equal(r.person(), null);
      assert.deepEqual([r.from("a-far"), r.from("a-far")], [null, null]);
      assert.equal(r.from("a-far"), "queue_full", "it is full now");
    }
  });

  // Fails if what other users' seats sent is counted by how many only, so that a few long ones fill
  // the queue.
  it("another's together hold half of its bytes at most", async (t) => {
    const r = await rig(t, {}, undefined, { queue_messages: 1000, queue_bytes: 4000 });
    const long = { body: "x".repeat(700) };
    const sent = ["b-two", "b-three", "b-two", "b-three"].map((name) => r.from(name, long));
    assert.equal(sent.at(-1), "queue_full", String(sent));
    assert.equal(sent[1], null, "each of them has less than half");
    assert.equal(r.person(), null);
    assert.equal(r.from("a-far", long), null);
  });

  // Fails if one's own seats that wait take all of the queue, the person's half included.
  it("what waits holds half at most, one's own too", async (t) => {
    const r = await rig(t, { closed: [], own_seats: true });
    r.clock.setNow("closed");
    for (const name of ["a-far", "b-two", "a-far", "b-three", "a-far"]) {
      assert.equal(r.from(name), null);
    }
    assert.equal(r.from("a-far"), "queue_full");
    assert.equal(r.from("b-two"), "queue_full");
    assert.equal(r.person(), null);
  });

  // Fails if another user wakes the session by their seat's state, which they can change as often as
  // they like; if one's own seat's state waits; or if what became of a message the seat sent itself
  // waits until the morning, whoever it was to.
  it("another's state waits; what became of one's own message does not", async (t) => {
    const r = await rig(t);
    ok(await r.dev.request("cap.set", { subject: "$sys.seat.*", deliver: "turn" }));
    ok(await r.dev.request("cap.set", { subject: "$sys.notice.a-dev", deliver: "turn" }));
    r.clock.setNow("closed");
    for (const seat of ["b-two", "a-far"]) {
      r.messages.sendSeatState({ line: "ops", seat, state: "blocked", launcher: null });
    }
    const states = await r.take();
    assert.match(states, /a-far/);
    assert.doesNotMatch(states, /b-two/);
    const of = { seat: "a-dev", id: "01HZZZZZZZZZZZZZZZZZ999999", recipient: "b-three" };
    const became: Notice[] = [
      { ...of, kind: "message_rejected", reason: "queue_full" },
      { ...of, kind: "not_delivered", reason: null, again: false },
      { ...of, kind: "delivered_late" },
      { ...of, kind: "outcome", how: "expired" },
      { kind: "expired", seat: of.seat, id: of.id, seats: ["b-three"] },
      { kind: "limited", seat: of.seat, id: of.id, seats: ["b-three"] },
      { kind: "sent_dropped", seat: of.seat, messages: [of] },
      { kind: "finish", seat: of.seat, items: [{ ...of, how: "done" }] },
    ];
    for (const n of became) {
      r.store.transaction(() => r.messages.noticeInTransaction("ops", n));
      assert.match(await r.take(r.dev, "idle"), /b-three/, n.kind);
    }
    r.clock.setNow("normal");
    assert.match(await r.take(), /b-two/);
  });

  // Fails if a notice kept with whose doing it tells of is counted anywhere as a message somebody sent:
  // in the queue's limits, in what may be missing (#1154), or in what did not get there.
  it("another's state is a notice wherever messages are counted", async (t) => {
    const r = await rig(t);
    r.messages.sendSeatState({ line: "ops", seat: "b-two", state: "blocked", launcher: null });
    const { messaging } = r.store;
    const [notice, ...more] = messaging.queueOf("ops", "a-dev", ["queued"]);
    assert.equal(more.length, 0);
    assert.equal(notice?.sender, "system:b-two");
    assert.equal(messaging.queueUsage("ops", "a-dev", "seat:b-two").messages, 0);
    assert.deepEqual(messaging.queueBySender("ops", "a-dev"), []);
    const id = notice?.messageId as string;
    messaging.setStage(id, "a-dev", "unconfirmed");
    assert.equal(messaging.unconfirmedOf("ops", "a-dev"), 0);
    messaging.setStage(id, "a-dev", "failed");
    const since = new Date(Date.now() - 60_000).toISOString();
    assert.deepEqual((await r.store.statsLog("ops", since, ["a-dev"])).lost, []);
  });

  // Fails if one thing set by itself changes the others, or a request that says nothing is taken; if
  // the page is not told that there is something to ask for again, or is told so for what only
  // came to wait; or if a session sees any of it.
  it("set in parts; and who follows this computer hears of it", async (t) => {
    const r = await rig(t);
    const night = { days: ["mon"], from: "22:00", to: "08:00" };
    const set = async (p: Record<string, unknown>) => ok(await r.op.request("hours.set", p));
    const now = async () => {
      const { own_seats, tell_others, spans } = ok(await r.op.request("hours.get"));
      return { own_seats, tell_others, spans };
    };
    await set({ own_seats: true });
    await set({ spans: [night] });
    await set({ tell_others: true });
    assert.deepEqual(await now(), { own_seats: true, tell_others: true, spans: [night] });
    await set({ own_seats: false });
    assert.deepEqual(await now(), { own_seats: false, tell_others: true, spans: [night] });
    for (const wrong of [{}, { line: "ops", seat: "a-dev" }, { spans: null }]) {
      const refused = await r.op.request("hours.set", wrong);
      assert.equal((refused["error"] as { code: string }).code, "bad_request");
    }
    assert.deepEqual(await now(), { own_seats: false, tell_others: true, spans: [night] });

    // The sources: as the seats until they are said apart, and as the seats again with null.
    const sources = async (p: Record<string, unknown>) => (await set(p))["sources"];
    assert.equal(await sources({ own_seats: true }), true);
    assert.equal(await sources({ sources: false }), false);
    assert.equal(await sources({ spans: [night] }), false, "stays, though it is false");
    assert.equal(await sources({ own_seats: false }), false);
    assert.equal(await sources({ sources: true }), true);
    assert.equal(await sources({ sources: null }), false);
    for (const wrong of [{ sources: "no" }, { own_seats: null }, { sources: true, line: "ops" }]) {
      const refused = await r.op.request("hours.set", wrong);
      assert.equal((refused["error"] as { code: string }).code, "bad_request");
    }

    type Shown = { closed: boolean; until: string | null; why: string | null; rev: number };
    const status = async (conn = r.op) => ok(await conn.request("local.status"))["hours"] as Shown;
    const before = await status();
    assert.equal(before.closed, false);
    assert.deepEqual(await status(), before, "asked again, nothing changed");
    const events: Shown[] = [];
    const follow = await r.op.request("local.follow", {});
    assert.equal(follow["ok"], true);
    r.clock.setNow("closed");
    await until(async () => {
      const f = await r.op.next((x) => x["event"] === "status");
      const hours = (f["status"] as { hours?: Shown }).hours;
      if (hours !== undefined) events.push(hours);
      return events.at(-1)?.closed === true;
    }, 10_000);
    const { closed, why, rev } = await status();
    assert.deepEqual([closed, why], [true, "now"]);
    assert.ok(rev > before.rev);
    r.from("b-two");
    assert.equal((await status()).rev, rev, "one more waits");
    // A setting alone, whether work is taken being the same.
    await set({ tell_others: false });
    assert.ok((await status()).rev > rev);
    assert.equal(await status(r.dev), undefined);
  });

  // Fails if a part a later batolin wrote ends the rest, is not told of, or goes when a seat's hours
  // are set; or if setting the computer's again is no way to be rid of it.
  it("what is not understood is told of until the hours are set again", async (t) => {
    const night = { days: ["mon"], from: "22:00", to: "08:00" };
    const r = await rig(t, { closed: [night], later: 1 });
    const get = async () => ok(await r.op.request("hours.get"));
    assert.deepEqual((await get())["ignored"], ['{"later":1}']);
    assert.deepEqual((await get())["spans"], [night]);
    for (const p of [{ line: "ops", seat: "a-dev", spans: [night] }, { own_seats: true }]) {
      assert.deepEqual(ok(await r.op.request("hours.set", p))["ignored"], ['{"later":1}']);
    }
    const set = ok(await r.op.request("hours.set", { spans: [night] }));
    assert.deepEqual(set["ignored"], []);
    assert.equal(set["own_seats"], true);
    assert.equal((set["seats"] as object[]).length, 1);
  });

  // Fails if hours set for a seat or on a line are still there once its user took it away, and so
  // are those of another that gets the name; if others' go with them; or if a session is rid of its
  // user's hours by giving up its seat and taking it again.
  it("a seat's own go with it, and a line's with the line; not when a session leaves", async (t) => {
    const r = await rig(t);
    const night = { days: ["mon"], from: "22:00", to: "08:00" };
    const its = async () =>
      (ok(await r.op.request("hours.get"))["seats"] as { line: string; seat: string }[]).map(
        (s) => `${s.line}:${s.seat}`,
      );
    await r.seat("a-two");
    for (const [line, seat] of [
      ["ops", "a-dev"],
      ["ops", "a-two"],
      ["ops", "a-far"],
      ["default", "a-dev"],
      ["gone", "ci"],
    ]) {
      ok(await r.op.request("hours.set", { line, seat, spans: [night] }));
    }
    ok(await r.dev.request("seat.unregister", { seat: "a-dev" }));
    assert.equal((await its()).length, 5, "the session's own doing");
    await r.seat("a-dev");
    ok(await r.op.request("seat.unregister", { seat: "a-dev" }));
    assert.deepEqual(await its(), ["ops:a-two", "ops:a-far", "default:a-dev", "gone:ci"]);
    r.store.hours.forget("gone");
    assert.deepEqual(await its(), ["ops:a-two", "ops:a-far", "default:a-dev"]);
  });

  // Fails if what was set for now is lost with the process that keeps it.
  it("what is set for now is kept", async (t) => {
    const r = await rig(t);
    const ends = Date.now() + 3_600_000;
    r.clock.setNow("closed", ends);
    assert.deepEqual(r.store.hours.now(), { state: "closed", until: ends });
    r.clock.setNow("normal");
    await until(() => r.store.hours.now() === null);
  });
});
