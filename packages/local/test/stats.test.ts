// `batolin stats` and log.stats (4.13, 4.14; #897): what a message waited for, by the states its seat
// went through; the figures from a real store; and the page, as kept in both languages.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { statsPage, took } from "../src/cli/commands/stats.ts";
import { width } from "../src/cli/picker.ts";
import { statsWords } from "../src/cli/words/stats.ts";
import { unknownUser } from "../src/cloud/parties.ts";
import { GATHER_MS } from "../src/local/delivery.ts";
import { localParts } from "../src/local/process.ts";
import { type Stats, statsOf, timesOf, waitedFor } from "../src/local/stats.ts";
import type { Store } from "../src/local/store/store.ts";
import { portsOf } from "./by-line.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox } from "./helpers.ts";
import { hubsOver } from "./two-hubs.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();
// The page has a time of this computer's.
process.env["TZ"] = "UTC";

const T = Date.parse("2026-12-27T08:00:00.000Z");
const at = (ms: number, t0 = T) => new Date(t0 + ms).toISOString();
const DAY = 24 * 60 * 60 * 1000;

// Fails if a wait on purpose is taken for batolin's slowness, or the other way round; if the turn a
// message begins is taken for one it waited for; if a session closed meanwhile, or batolin started
// again, is passed over; or if something is made up where nothing is known.
it("what a message waited for", () => {
  const idle = { at: 0, state: "idle" } as const;
  const turn = (at: number) => ({ at, state: "turn" }) as const;
  assert.equal(waitedFor([idle], 1_000, 2_500), "free");
  assert.equal(waitedFor([idle, turn(2_400)], 1_000, 2_500), "free", "the turn it began");
  assert.equal(waitedFor([idle, turn(1_200)], 1_000, 61_000), "turn", "one began as it waited");
  assert.equal(waitedFor([turn(0)], 1_000, 121_000), "turn", "kept two minutes, and in");
  assert.equal(waitedFor([turn(0), { at: 9_000, state: "idle" }], 1_000, 9_100), "turn");
  assert.equal(waitedFor([{ at: 0, state: "none" }], 1_000, 2_500), "not_open");
  assert.equal(waitedFor([idle, { at: 5_000, state: "none" }], 1_000, 9_000), "not_open");
  assert.equal(waitedFor([idle, { ...idle, at: 5_000 }], 1_000, 9_000), "not_open", "told anew");
  // In a turn all along, whatever it is told as: working, then running before it is idle.
  const inTurn = (at: number, as: string) => ({ ...turn(at), as });
  const on = [inTurn(0, "working"), inTurn(5_000, "running")];
  assert.equal(waitedFor(on, 1_000, 9_000), "turn");
  assert.equal(waitedFor([...on, inTurn(6_000, "running")], 1_000, 9_000), "not_open");
  assert.equal(waitedFor([idle, turn(9_500)], 1_000, 9_000), "free", "what came after");
  assert.equal(waitedFor([{ ...idle, at: 5_000 }], 1_000, 9_000), null, "nothing from before");
  assert.equal(waitedFor([], 1_000, 9_000), null);
});

it("half within, and nine in ten: none of too few", () => {
  assert.deepEqual(timesOf([]), { n: 0, half: null, most: null });
  assert.deepEqual(timesOf([5, 1, 3]), { n: 3, half: 3, most: null });
  assert.deepEqual(timesOf([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]), { n: 10, half: 5, most: 9 });
});

/**
 * Messages put into a store as they came and went, at times of the test's own: from `t0`, which is
 * now where a local process has the store, for that clears away what is old by the real clock.
 */
function log(store: Store, line = "default", t0 = T) {
  const db = (store as unknown as { db: DatabaseSync }).db;
  let n = 0;
  const event = (ms: number, type: string, more: Record<string, string | number>) => {
    const row = { ts: at(ms, t0), type, line, ...more };
    const keys = Object.keys(row);
    db.prepare(
      `INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
    ).run(...(Object.values(row) as (string | number)[]));
  };
  const from = (seat: string) => JSON.stringify({ kind: "seat", name: seat, instance: "1.1" });
  const sent = (
    by: string,
    to: string,
    [accepted, queued, handed]: [number, number | null, number | null],
    more: { mode?: string; urgent?: true; reply_to?: string; gone?: true } = {},
  ) => {
    const id = `01STATS${String(++n).padStart(19, "0")}`;
    const [subject, urgent] = [`seat.${to}`, more.urgent === true ? { urgent: 1 } : {}];
    event(accepted, "accepted", { message_id: id, subject, from_json: from(by), ...urgent });
    if (more.gone !== true) {
      db.prepare(
        `INSERT INTO messages (id, line, ts, subject, from_kind, from_name, origin, deliver, reply_to, refs, body)
         VALUES (?, ?, ?, ?, 'seat', ?, 'session', 'now', ?, '[]', 'a secret')`,
      ).run(id, line, at(accepted), subject, by, more.reply_to ?? null);
      if (queued !== null)
        db.prepare(
          `INSERT INTO deliveries (message_id, line, seat, sender, bytes, ceiling, stage, updated, queued_at)
           VALUES (?, ?, ?, ?, 1, 'now', 'handed', ?, ?)`,
        ).run(id, line, to, `seat:${by}`, at(accepted), at(queued));
    }
    if (handed !== null)
      event(handed, "handed", {
        ...{ message_id: id, seat: to, subject, from_json: from(by), mode: more.mode ?? "now" },
        ...urgent,
      });
    return id;
  };
  return {
    event,
    sent,
    state: (ms: number, seat: string, reason: string) => event(ms, "state", { seat, reason }),
  };
}

describe("log.stats (4.14)", () => {
  // Fails if a figure is of the wrong kind of wait, of a time by another computer's clock, or counts
  // what is batolin's own; if one no longer known is made up; or if the text of a message is in it.
  it("each message under what it waited for", async (t) => {
    const w = await world(t);
    for (const s of ["fe", "ops"]) await w.seat(s);
    const l = log(w.store);
    const { sent, state, event } = l;
    state(-DAY * 3, "fe", "idle");
    state(-DAY * 3, "ops", "idle");
    const asked = sent("ops", "fe", [0, 0, 1_600]);
    state(2_000, "fe", "working");
    sent("ops", "fe", [10_000, 10_000, 58_000]);
    state(57_900, "fe", "idle");
    sent("fe", "ops", [361_600, 361_600, 363_100], { reply_to: asked });
    // From another computer, whose clock is an hour behind: by when it was queued here.
    sent("far", "fe", [70_000 - 3_600_000, 70_000, 71_500]);
    // One long gone but for the log: written here, so by that; and one from elsewhere, not known.
    sent("ops", "fe", [80_000, null, 82_000], { gone: true });
    sent("far", "fe", [90_000, null, 92_000], { gone: true });
    sent("ops", "fe", [100_000, 100_000, 100_050], { urgent: true });
    sent("ops", "fe", [110_000, 110_000, 400_000], { mode: "passive" });
    const put = sent("ops", "fe", [420_000, 420_000, 421_500]);
    event(422_000, "failed", { message_id: put, seat: "fe" });
    event(430_000, "handed", {
      message_id: put,
      seat: "fe",
      from_json: JSON.stringify({ kind: "seat", name: "ops", instance: "1.1" }),
      mode: "now",
    });
    const less = sent("ops", "fe", [500_000, 500_000, 900_000]);
    event(500_100, "limited", { message_id: less, seat: "fe" });
    event(1_000_000, "claimed", { seat: "ops" });
    sent("fe", "ops", [1_100_000, 1_100_000, 1_200_000]);
    event(1_300_000, "handed", {
      message_id: "01NOTICE",
      seat: "fe",
      from_json: '{"kind":"system"}',
      mode: "now",
    });
    event(1_300_000, "rejected", {
      subject: "seat.fe",
      from_json: JSON.stringify({ kind: "seat", name: "ops", instance: "1.1" }),
    });
    event(1_300_000, "rejected", { reason: "bad_credential" });
    sent("ops", "fe", [-2 * DAY, -2 * DAY, -2 * DAY + 5]);

    const o = {
      ...{
        store: w.store,
        parties: () => ({ collaborators: [] }),
        self: () => null,
        gatherMs: 1_500,
      },
      ...{ seatNames: () => ["fe", "ops"], now: () => T + 2_000_000 },
    };
    const s = await statsOf(o, "default", T - DAY);
    const [fe, ops] = [s.seats.find((x) => x.seat === "fe"), s.seats.find((x) => x.seat === "ops")];
    assert.deepEqual(fe, {
      ...{ seat: "fe", received: 9, sent: 2 },
      free: { n: 3, half: 1_600, most: null },
      turn: { n: 1, half: 48_000, most: null },
      otherwise: { not_open: 0, failed: 1, limited: 1 },
      ...{ urgent: 1, along: 1, unclear: 1 },
      answered: { n: 1, half: 360_000, most: null },
    });
    assert.deepEqual(
      [ops?.received, ops?.sent, ops?.otherwise.not_open, ops?.free.n],
      [2, 7, 1, 1],
    );
    assert.deepEqual(s.not_delivered, {
      rejected: 1,
      expired: 0,
      dropped: 0,
      not_sent: 0,
      failed: 0,
    });
    assert.doesNotMatch(JSON.stringify(s), /secret/);
    const all = await statsOf(o, "default", T - 3 * DAY);
    assert.equal(all.seats.find((x) => x.seat === "fe")?.received, 10);
  });

  // Fails if a seat, or a session that is none, learns from it who writes to whom.
  it("an operator's alone; no further back than the log is kept; a time is needed", async (t) => {
    const w = await world(t);
    const fe = await w.seat("fe");
    const asks = { from: at(0) };
    assert.equal(code(await fe.request("log.stats", asks)), "not_allowed");
    const none = await w.open({ session_hint: { host: "claude-code", session_id: "u1" } });
    assert.equal(code(await none.request("log.stats", asks)), "not_allowed");
    const op = await w.open();
    assert.equal(code(await op.request("log.stats", {})), "bad_request");
    const s = ok(
      await op.request("log.stats", { from: "2001-01-01T00:00:00Z" }),
    ) as unknown as Stats;
    assert.ok(Date.now() - Date.parse(s.from) < 15 * DAY, s.from);
    // As it is set here: a test's process keeps nothing.
    assert.deepEqual([s.gather_ms, GATHER_MS.idle], [0, 1_500]);
  });

  // Fails if whom this computer is of is asked of anything but what the hub said: with no seat here,
  // a collaborator was taken for the owner, and told the names of the owner's seats.
  it("a collaborator's computer, without a seat: by the user the hub says it is", async (t) => {
    const sb = new Sandbox(t);
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const { store } = local;
    assert.ok(store);
    const now = Date.now();
    log(store, "ops", now).sent("boss", "ann-fe", [0, 0, 1_600]);
    const lines = store.cloudLines;
    lines.claim("https://hub.example.com", "A".repeat(43));
    lines.setJoined(["ops"]);
    lines.put({
      ...{ line: "ops", version: 1, retention_days: 14, rulesProblem: null, subscriptions: [] },
      rulesText: JSON.stringify({ version: 3 }),
      // Hers on another computer: the hub says so.
      names: [{ kind: "seat", name: "ann-fe", device: null, holder: 1, user: "lan:ann" }],
      ...{ view: "collaborator", owner: "lan:boss" },
      collaborators: [{ user: "lan:ann", name: "Ann", prefix: "ann-" }],
    });
    const op = await sb.raw();
    t.after(() => op.close());
    await op.helloReply({ line: "ops" });
    const asked = async () => {
      const s = ok(await op.request("log.stats", { from: at(-DAY, now) })) as unknown as Stats;
      return s.pairs.map((p) => [p.from.kind, p.to.kind]);
    };
    lines.setSelfUser("lan:ann");
    assert.deepEqual(await asked(), [["others", "seat"]], "the owner's not named, hers is");
    lines.setSelfUser(null);
    assert.deepEqual(await asked(), [["others", "others"]], "not known who");
  });

  // Fails if who this computer's person is on a line is what another hub says they are (0043).
  it("on two hubs: by the user the line's own hub says", async (t) => {
    let two!: ReturnType<typeof hubsOver>;
    const w = await world(t, { version: 1 }, (store) => {
      two = hubsOver(t, store);
      return { ...portsOf(two.hubs), cloud: two.a.parts.cloud };
    });
    const now = Date.now();
    log(w.store, "beta", now).sent("boss", "ann-fe", [0, 0, 1_600]);
    two.joined(two.a, "alpha");
    const its = w.store.cloudLines.of("second");
    its.setJoined(["beta"]);
    its.put({
      ...{ line: "beta", version: 1, retention_days: 14, rulesProblem: null, subscriptions: [] },
      rulesText: JSON.stringify({ version: 3 }),
      names: [{ kind: "seat", name: "ann-fe", device: null, holder: 1, user: "lan:ann" }],
      ...{ view: "collaborator", owner: "lan:boss" },
      collaborators: [{ user: "lan:ann", name: "Ann", prefix: "ann-" }],
    });
    const op = await w.open({ line: "beta" });
    const asked = async () => {
      const s = ok(await op.request("log.stats", { from: at(-DAY, now) })) as unknown as Stats;
      return s.pairs.map((p) => [p.from.kind, p.to.kind]);
    };
    w.store.cloudLines.of("").setSelfUser("lan:else");
    its.setSelfUser("lan:ann");
    assert.deepEqual(await asked(), [["others", "seat"]]);
  });

  // Fails if other people's seats are named, or told apart, to one who shares a line with them: the
  // owner's to a collaborator too, also where they have no seat here; or one that nobody is known to
  // have, or any when it is not known who this is. Or if one's own on another computer are not.
  it("other people's seats are one", async (t) => {
    const w = await world(t);
    const { sent } = log(w.store);
    sent("boss", "ann-fe", [0, 0, 1_600]);
    sent("ann-fe", "ann-far", [5_000, null, null]);
    sent("bob-qa", "boss", [6_000, null, null]);
    sent("new", "boss", [7_000, null, null]);
    const ann = "lan:ann";
    const collaborators = [
      { user: ann, prefix: "ann-" },
      { user: "lan:bob", prefix: "bob-" },
    ];
    const ownerOf = (name: string) =>
      name === "new"
        ? unknownUser(name)
        : (collaborators.find((c) => name.startsWith(c.prefix))?.user ?? null);
    const seen = async (self: string | null | undefined, here: string[]) => {
      const o = { store: w.store, gatherMs: 1_500, now: () => T + DAY / 2, self: () => self };
      const more = { parties: () => ({ collaborators, ownerOf }), seatNames: () => here };
      const s = await statsOf({ ...o, ...more }, "default", T - DAY);
      const as = (p: Stats["pairs"][number]["from"]) => p.name ?? p.kind;
      return s.pairs.map((p) => `${as(p.from)} → ${as(p.to)} ${p.n}`).sort();
    };
    const hers = ["ann-fe → ann-far 1", "others → ann-fe 1", "others → others 2"];
    assert.deepEqual(await seen(ann, ["ann-fe"]), hers);
    assert.deepEqual(await seen(ann, []), hers, "her last seat here removed");
    const boss = ["boss → others 1", "others → boss 2", "others → others 1"];
    assert.deepEqual(await seen(null, ["boss"]), boss);
    assert.deepEqual(await seen(null, []), boss);
    assert.deepEqual(await seen(undefined, []), ["others → others 4"], "not known who");
  });
});

const times = (n: number, half: number | null, most: number | null) => ({ n, half, most });
const NONE = { not_open: 0, failed: 0, limited: 0 };
const REST = { urgent: 0, along: 0, unclear: 0, otherwise: NONE };
const seat = (name: string) => ({ kind: "seat" as const, name });
const BUSY: Stats = {
  ...{ line: "team", from: at(-DAY), to: at(0), gather_ms: 1_500 },
  seats: [
    {
      ...{ seat: "fe", received: 42, sent: 31, ...REST },
      ...{ free: times(28, 1_620, 2_140), turn: times(14, 48_000, 120_000) },
      answered: times(30, 360_000, 900_000),
    },
    {
      ...{ seat: "review", received: 21, sent: 20, ...REST, urgent: 1, along: 2 },
      ...{ free: times(11, 1_610, 1_900), turn: times(7, 63_000, null) },
      answered: times(16, 660_000, 7_200_000),
    },
    {
      ...{ seat: "ops", received: 3, sent: 1, ...REST, otherwise: { ...NONE, not_open: 2 } },
      ...{ free: times(1, 1_510, null), turn: times(0, null, null) },
      answered: times(0, null, null),
    },
  ],
  pairs: [
    { from: seat("fe"), to: seat("review"), n: 17 },
    { from: seat("review"), to: seat("fe"), n: 16 },
    { from: { kind: "person", name: null }, to: seat("fe"), n: 9 },
    { from: { kind: "others", name: null }, to: seat("fe"), n: 6 },
    { from: { kind: "source", name: "ci" }, to: { kind: "subject", name: "build.done" }, n: 4 },
  ],
  pairs_more: 27,
  not_delivered: { rejected: 1, expired: 0, dropped: 0, not_sent: 0, failed: 1 },
};
const LOST_NONE = { rejected: 0, expired: 0, dropped: 0, not_sent: 0, failed: 0 };
const SAMPLES: [string, Stats, Parameters<typeof statsPage>[1]][] = [
  ["a day", BUSY, { ms: DAY, n: 24, unit: "h" }],
  [
    "a month asked for, the log kept for less",
    {
      ...BUSY,
      seats: BUSY.seats.slice(2),
      pairs: BUSY.pairs.slice(0, 1),
      pairs_more: 0,
      not_delivered: LOST_NONE,
    },
    { ms: 30 * DAY, n: 30, unit: "d" },
  ],
  [
    "nothing",
    { ...BUSY, seats: [], pairs: [], pairs_more: 0, not_delivered: LOST_NONE },
    { ms: DAY, n: 24, unit: "h" },
  ],
];

describe("the page of batolin stats", () => {
  // Fails if a page is other than it was read and kept (BATOLIN_TEST_WRITE=1 writes it anew).
  it("as kept, in both languages; in 80 columns", () => {
    for (const language of ["en", "zh"] as const) {
      const pages = SAMPLES.map(([name, s, since]) => [
        `# ${name}`,
        ...statsPage(s, since, language),
      ]);
      const text = `${pages.map((p) => p.join("\n")).join("\n\n")}\n`;
      const file = new URL(`./fixtures/stats.${language}.txt`, import.meta.url);
      if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, text);
      assert.equal(text, readFileSync(file, "utf8"));
      const table = pages[0]?.slice(3, 8) ?? [];
      for (const l of table) assert.ok(width(l) <= 80, `${width(l)}: ${l}`);
    }
  });

  it("a length of time, in two figures at most", () => {
    const say = statsWords("en");
    const of = [40, 1_620, 9_960, 48_400, 59_600, 600_000, 3_600_000, 40 * 3_600_000, 3 * DAY];
    assert.deepEqual(
      of.map((ms) => took(ms, say)),
      ["0 s", "1.6 s", "10 s", "48 s", "1 min", "10 min", "1 h", "40 h", "3 d"],
    );
  });
});
