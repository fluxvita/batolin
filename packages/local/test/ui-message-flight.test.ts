import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { emitTargetRipple, launchSignalPulse, markSeats } from "../src/ui/page/canvas-shared.js";
import { territoryLayout } from "../src/ui/page/graph.js";
import {
  createMessageFlights,
  flightLine,
  GATHER_MS,
  MAX_FLIGHTS,
  MAX_RIPPLES,
  RIPPLE_MS,
} from "../src/ui/page/message-flight.js";
import {
  activeFlowEdges,
  buildThreads,
  nextQuietAt,
  QUIET_PAIR_MS,
} from "../src/ui/page/threads.js";

// A message seen going from one seat to the other on the board (#624): what of the run log is
// drawn, when, and what is not. The time is the test's.

function board(o: { closed?: boolean } = {}) {
  let now = Date.parse("2026-12-25T12:00:00Z");
  let timers: { at: number; fn: () => void }[] = [];
  const said: string[] = [];
  const lines: [string, string, number][] = [];
  const landing: (() => void)[] = [];
  let next = 100;
  const conn = { open: o.closed !== true };
  const flights = createMessageFlights({
    follow: (line) => {
      if (!conn.open) return null;
      said.push(`follow ${line}`);
      return next++;
    },
    unfollow: (id) => said.push(`unfollow ${id}`),
    sent: (from, to, ts) => lines.push([from, to, ts]),
    fly: (f, onLanded) => {
      said.push(`${f.from} > ${f.to}${f.count > 1 ? ` x${f.count}` : ""}${f.urgent ? " !" : ""}`);
      landing.push(onLanded);
    },
    ripple: (seat, urgent) => said.push(`(${seat})${urgent ? " !" : ""}`),
    clear: () => said.push("clear"),
    later: (fn, ms) => timers.push({ at: now + ms, fn }),
    now: () => now,
  });
  const pass = (ms: number) => {
    now += ms;
    const due = timers.filter((t) => t.at <= now);
    timers = timers.filter((t) => t.at > now);
    for (const t of due) t.fn();
  };
  /** What was drawn or asked for since the last time. */
  const since = () => said.splice(0);
  const log = (record: Record<string, unknown>, id = next - 1) =>
    flights.push({ type: "event", id, event: { event: "log", record } });
  const from = (name: string) => ({ kind: "seat", name });
  let n = 0;
  return {
    ...{ flights, pass, since, log, conn, lines, land: () => landing.shift()?.() },
    accepted: (a: string, b: string, more: Record<string, unknown> = {}, ago = 0) => {
      const message_id = `m${++n}`;
      const ts = new Date(now - ago).toISOString();
      log({ type: "accepted", ts, from: from(a), subject: `seat.${b}`, message_id, ...more });
      return message_id;
    },
    handed: (seat: string, message_id: string, more: Record<string, unknown> = {}) =>
      log({ type: "handed", seat, subject: `seat.${seat}`, message_id, ...more }),
  };
}

function following() {
  const b = board();
  b.flights.sync("team");
  assert.deepEqual(b.since(), ["follow team"]);
  return b;
}

describe("a message seen going from seat to seat", () => {
  // Fails if a message sent is not one bead from its sender to its recipient; if it ripples before
  // it is delivered; or if it is not seen when it is, minutes later.
  it("sent: a bead; delivered later: a ripple then", () => {
    const b = following();
    const id = b.accepted("orch", "dev");
    assert.deepEqual(
      b.lines,
      [["orch", "dev", Date.parse("2026-12-25T12:00:00Z")]],
      "told of at once, for its line to be there",
    );
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["orch > dev"]);
    b.land();
    b.pass(90_000);
    assert.deepEqual(b.since(), [], "sent, not delivered");
    b.handed("dev", id);
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["(dev)"]);
  });

  // Fails if a message delivered at once ripples before its bead is there, or twice.
  it("delivered while the bead is on its way: the ripple when it lands, once", () => {
    for (const wait of [0, GATHER_MS]) {
      const b = following();
      const id = b.accepted("orch", "dev");
      b.pass(wait);
      b.handed("dev", id);
      b.pass(GATHER_MS);
      assert.deepEqual(b.since(), ["orch > dev"]);
      b.land();
      b.pass(1000);
      assert.deepEqual(b.since(), ["(dev)"]);
    }
  });

  // Fails if messages that go in together are a bead each, or lose their number; if another pair's
  // or the other way's are counted in; or if a batch that is taken in ripples once for each.
  it("several together: one bead with a number, one ripple", () => {
    const b = following();
    const ids = [b.accepted("orch", "dev"), b.accepted("orch", "dev")];
    b.pass(100);
    ids.push(b.accepted("orch", "dev"));
    b.accepted("orch", "qa");
    b.accepted("dev", "orch");
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["orch > dev x3", "orch > qa", "dev > orch"]);
    for (let i = 0; i < 3; i++) b.land();
    for (const id of ids) b.handed("dev", id);
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["(dev)"]);
  });

  // Fails if an urgent message looks like another, or one that was not treated as urgent as if it was.
  it("urgent: another tone, unless it was not taken as urgent", () => {
    const b = following();
    const id = b.accepted("orch", "dev", { urgent: true });
    b.accepted("orch", "qa", { urgent: true, urgent_ignored: true });
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["orch > dev !", "orch > qa"]);
    b.land();
    b.handed("dev", id, { urgent: true });
    b.handed("qa", "other", { urgent: true, urgent_ignored: true });
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["(dev) !", "(qa)"]);
  });

  // Fails if a recipient or a sender the record does not name is guessed; or if what is delivered of
  // such a message is not seen.
  it("a Thread, batolin itself: no bead, only the ripple", () => {
    const b = following();
    b.accepted("orch", "dev", { subject: "t.release.notes" });
    b.accepted("", "dev", { from: { kind: "system", name: "batolin" } });
    b.accepted("", "dev", { from: null });
    b.accepted("dev", "dev");
    b.log({ type: "accepted", truncated: true });
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), []);
    b.handed("dev", "t1");
    b.handed("qa", "t1");
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["(dev)", "(qa)"]);
    // As it is on a line only on this computer, and on one of several.
    b.accepted("", "dev", { from: { kind: "person", user: null } });
    b.accepted("", "qa", { from: { kind: "person", user: "lan:alice" } });
    b.accepted("", "dev", { from: { kind: "source", name: "github" } });
    b.pass(GATHER_MS);
    assert.deepEqual(
      b.since(),
      ["__person__ > dev", "__person__ > qa", "github > dev"],
      "these have a place",
    );
  });

  // Fails if messages that waited while the hub was not reached, and come all at once when it is
  // again, look as if they were sent now; if their delivery is not seen; or if one sent now by a
  // computer whose clock is somewhat off, either way, is not.
  it("one sent long ago that arrives now: no bead, the ripple when it is delivered", () => {
    const b = following();
    const id = b.accepted("orch", "dev", {}, 600_000);
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), []);
    b.handed("dev", id);
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["(dev)"]);
    b.accepted("orch", "dev", {}, 30_000);
    b.accepted("orch", "qa", {}, -300_000);
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["orch > dev", "orch > qa"]);
  });

  // Fails if there is no end to what is drawn at once, or none is drawn any more after such a time.
  it("a limit on how many at once, and again after", () => {
    const b = following();
    for (let i = 0; i < 40; i++) b.accepted("orch", `s${i}`);
    b.pass(GATHER_MS);
    assert.equal(b.since().length, MAX_FLIGHTS);
    for (let i = 0; i < MAX_FLIGHTS; i++) b.land();
    b.accepted("orch", "dev");
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["orch > dev"]);
    b.land();
    for (let i = 0; i < 40; i++) b.handed(`s${i}`, `x${i}`);
    b.pass(GATHER_MS);
    assert.equal(b.since().length, MAX_RIPPLES);
    b.pass(RIPPLE_MS);
    b.handed("dev", "y");
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["(dev)"]);
  });

  // Fails if the stream stays open where nobody looks, if a stream of another line is drawn, or if
  // what was on its way is drawn on the next board, when it lands or when it was still gathered.
  it("another line, or the board not seen: its stream closed, nothing of before drawn", () => {
    const b = following();
    const id = b.accepted("orch", "dev");
    b.pass(GATHER_MS);
    b.handed("dev", id);
    b.accepted("orch", "qa");
    b.flights.sync("team");
    assert.deepEqual(b.since(), ["orch > dev"], "the same line: left alone");
    b.flights.sync(null);
    assert.deepEqual(b.since(), ["unfollow 100", "clear"]);
    b.land();
    b.pass(1000);
    assert.equal(b.log({ type: "handed", seat: "dev", message_id: "m1" }, 100), false);
    b.flights.sync("other");
    b.pass(1000);
    assert.deepEqual(b.since(), ["follow other"]);
    b.accepted("a", "b");
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["a > b"]);
  });

  // Fails if the stream is not opened again when the connection is back, or is asked for over and
  // over once it has ended; or if the pushes of the page's other streams are taken.
  it("the connection gone, the stream ended, others' pushes", () => {
    const b = board({ closed: true });
    b.flights.sync("team");
    assert.deepEqual(b.since(), []);
    b.conn.open = true;
    b.flights.sync("team");
    assert.deepEqual(b.since(), ["follow team"]);
    b.flights.disconnected();
    b.flights.sync("team");
    assert.deepEqual(b.since(), ["clear", "follow team"]);
    assert.equal(b.flights.push({ type: "event", id: 7, event: {} }), false);
    assert.equal(b.flights.push({ type: "ended", id: 101, error: {} }), true);
    b.flights.sync("team");
    assert.deepEqual(b.since(), []);
  });

  // Fails if messages are followed while the board is not what is seen.
  it("only while the board is seen", () => {
    const page = {
      ...{ connected: true, line: "team", view: "now" },
      ...{ entryMode: false, constellationMode: false },
    };
    assert.equal(flightLine(page, false), "team");
    assert.equal(flightLine(page, true), null, "the window hidden");
    for (const not of [
      { connected: false },
      { view: "dev" },
      { entryMode: true },
      { constellationMode: true },
      { line: null },
    ]) {
      assert.equal(flightLine({ ...page, ...not }, false), null, JSON.stringify(not));
    }
  });
});

interface Node {
  tag: string;
  attrs: Record<string, string>;
  children: Node[];
  textContent: string;
}

describe("drawing it", () => {
  /** A layer to draw on, the frames that were asked for, and lines to go along. */
  function layer(t: TestContext, reduced = false) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const g = globalThis as Record<string, unknown>;
    const was = { window: g["window"], raf: g["requestAnimationFrame"] };
    t.after(() => {
      g["window"] = was.window;
      g["requestAnimationFrame"] = was.raf;
    });
    const frames: ((now: number) => void)[] = [];
    g["window"] = { matchMedia: () => ({ matches: reduced }) };
    g["requestAnimationFrame"] = (fn: (now: number) => void) => frames.push(fn);
    const make = (tag: string) => {
      const node = {
        ...{ tag, attrs: {} as Record<string, string>, children: [] as unknown[], textContent: "" },
        parent: null as { children: unknown[] } | null,
        ownerDocument: doc,
        setAttribute: (k: string, v: string) => {
          node.attrs[k] = v;
        },
        append: (...xs: { parent: unknown }[]) => {
          for (const x of xs) x.parent = node;
          node.children.push(...xs);
        },
        remove: () => {
          const all = node.parent?.children ?? [];
          if (all.includes(node)) all.splice(all.indexOf(node), 1);
        },
      };
      return node;
    };
    const doc = { createElementNS: (_: string, tag: string) => make(tag) };
    const svg = make("svg");
    const box = (x: number) => ({ x, y: 0, w: 40, h: 20 });
    const lay = {
      anchors: new Map([
        ["a", box(0)],
        ["b", box(100)],
      ]),
    };
    /** A line of the board, straight, at height `y`. */
    const line = (y: number) => {
      const classes = new Set<string>();
      const path = {
        classList: {
          add: (...c: string[]) => {
            for (const x of c) classes.add(x);
          },
          remove: (...c: string[]) => {
            for (const x of c) classes.delete(x);
          },
        },
        getTotalLength: () => 100,
        getPointAtLength: (at: number) => ({ x: at, y }),
      };
      return { classes, path: path as never };
    };
    const t0 = performance.now();
    return {
      ...{ svg: svg as never, lay: lay as never, frames, line },
      /** The next frame, `ms` after the start. */
      frame: (ms: number) => frames.shift()?.(t0 + ms),
      drawn: () => {
        const all = (n: Node): Node[] => [n, ...n.children.flatMap(all)];
        return all(svg as unknown as Node).slice(1);
      },
    };
  }

  // Fails if the bead goes another way than along the line of the board; if it stays on a line that
  // was drawn anew, or moved, meanwhile; if it does not end at the end, never lands or lands twice;
  // or leaves itself or the line's brightness behind.
  it("a bead goes along the line on the board, also when that is drawn anew", (t) => {
    const l = layer(t);
    const [before, after] = [l.line(10), l.line(70)];
    let now = before;
    let landed = 0;
    launchSignalPulse(l.svg, () => now.path, {
      ...{ count: 3, tone: "gold", onLanded: () => landed++ },
    });
    const at = () => l.drawn().find((n) => n.attrs["transform"] !== undefined)?.attrs["transform"];
    assert.equal(at(), "translate(0.0 10.0)");
    assert.deepEqual([...before.classes], ["is-carrying", "is-urgent"]);
    assert.ok(l.drawn().some((n) => n.textContent === "×3"));
    assert.ok(l.drawn().some((n) => n.attrs["class"] === "fx-bead is-gold"));
    assert.ok(!l.drawn().some((n) => n.tag === "path"), "no line of its own");
    now = after;
    l.frame(450);
    assert.match(at() ?? "", /^translate\((4\d|5\d)\.\d 70\.0\)$/);
    assert.ok(after.classes.has("is-carrying"));
    for (let i = 10; l.frames.length > 0 && i < 100; i++) l.frame(i * 50);
    assert.equal(landed, 1);
    assert.deepEqual(l.drawn(), []);
    assert.deepEqual([...after.classes], []);
    launchSignalPulse(l.svg, () => now.path);
    assert.ok(!l.drawn().some((n) => n.tag === "text"));
  });

  // Fails if one that cannot be drawn is never said to have landed: it would count for ever; or if
  // the bead is stuck, or fails, when its line goes from the board on the way.
  it("no line on the board: landed at once, nothing drawn; gone on the way: it still lands", (t) => {
    const l = layer(t);
    let landed = 0;
    launchSignalPulse(l.svg, () => null, { onLanded: () => landed++ });
    launchSignalPulse(null, () => l.line(1).path, { onLanded: () => landed++ });
    assert.equal(landed, 2);
    assert.deepEqual(l.drawn(), []);
    assert.equal(l.frames.length, 0);
    let there = true;
    const line = l.line(1);
    launchSignalPulse(l.svg, () => (there ? line.path : null), { onLanded: () => landed++ });
    there = false;
    for (let i = 1; l.frames.length > 0 && i < 100; i++) l.frame(i * 50);
    assert.equal(landed, 3);
    assert.deepEqual(l.drawn(), []);
  });

  // Fails if something moves where less motion is asked for, or a mark stays.
  it("less motion: a ripple is not drawn, a mark stands still and goes", (t) => {
    const l = layer(t, true);
    emitTargetRipple(l.svg, l.lay, "b");
    assert.deepEqual(l.drawn(), []);
    markSeats(l.svg, l.lay, ["a", "b", "gone"], "gold");
    assert.deepEqual(
      l.drawn().map((n) => n.attrs["class"]),
      ["fx-seat-mark is-gold", "fx-seat-mark is-gold"],
    );
    t.mock.timers.tick(1000);
    assert.deepEqual(l.drawn(), []);
  });
});

describe("the lines between two that write to each other", () => {
  const NOW = Date.parse("2026-12-25T12:00:00Z");
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  let n = 0;
  const msg = (from: string | Record<string, unknown>, to: string, ms: number, more = {}) => ({
    ...{ id: `m${++n}`, line: "team", ts: ago(ms), subject: `seat.${to}`, body: "x", refs: [] },
    from: typeof from === "string" ? { kind: "seat", name: from } : from,
    ...{ origin: "session", reply_to: null, ...more },
  });
  const states = (more: Record<string, Record<string, unknown>> = {}) =>
    new Map(
      ["orch", "dev", "qa"].map((seat) => [
        seat,
        { seat, state: "idle", instance: {}, undelivered: 0, ...more[seat] },
      ]),
    );
  const lines = (
    messages: ReturnType<typeof msg>[],
    o: {
      states?: Map<string, Record<string, unknown>>;
      highlight?: string;
      now?: number;
      sent?: { from: string; to: string; ts: number }[];
    } = {},
  ) => {
    const s = o.states ?? states();
    const threads = buildThreads(messages as never, s);
    return activeFlowEdges(messages, threads, o.highlight ?? null, s, "alice", "box", {
      now: o.now ?? NOW,
      sent: o.sent ?? [],
    });
  };
  const shown = (edges: ReturnType<typeof lines>) =>
    edges.filter((e) => e.quietMs === null).map((e) => e.id);

  // Fails if ten minutes are not ten minutes, are counted from another time than the messages', or
  // one direction goes before the other.
  it("ten minutes without a message, either way: both go", () => {
    const talk = [msg("orch", "dev", 3 * QUIET_PAIR_MS), msg("dev", "orch", QUIET_PAIR_MS - 1)];
    assert.deepEqual(shown(lines(talk)), ["orch->dev", "dev->orch"]);
    assert.deepEqual(
      lines(talk, { now: NOW + 1 }).map((e) => e.quietMs),
      [0, 0],
    );
    assert.deepEqual(
      lines(talk, { now: NOW + 3001 }).map((e) => e.quietMs),
      [3000, 3000],
    );
    assert.deepEqual(
      shown(lines([...talk, msg("orch", "dev", -5000)], { now: NOW + 5000 })),
      ["orch->dev", "dev->orch"],
      "one more message: both again",
    );
    assert.equal(QUIET_PAIR_MS, 600_000);
  });

  // Fails if a line goes while something between the two waits, or stays when it no longer does.
  it("what waits keeps the line: not delivered, not answered, a Thread that goes on or is highlighted", () => {
    const old = 2 * QUIET_PAIR_MS;
    const [m, other] = [msg("orch", "dev", old), msg("qa", "dev", 2 * old)];
    assert.deepEqual(shown(lines([m, other])), []);
    assert.deepEqual(
      shown(lines([m, other], { states: states({ dev: { undelivered: 1 } }) })),
      ["orch->dev"],
      "the last one waits, not the one before",
    );
    assert.deepEqual(
      shown(lines([m, other], { states: states({ dev: { undelivered: null } }) })),
      [],
      "not known, as of a seat elsewhere",
    );
    assert.deepEqual(shown(lines([m, other], { highlight: m.id })), ["orch->dev"]);
    assert.deepEqual(shown(lines([m], { states: states({ dev: { state: "working" } }) })), [
      "orch->dev",
    ]);
    const q = msg("orch", "dev", old, { mark: "question" });
    assert.deepEqual(shown(lines([q])), ["orch->dev"]);
    assert.deepEqual(shown(lines([q, msg("dev", "orch", old - 1, { reply_to: q.id })])), []);
  });

  // Fails if the line that is drawn before its message is fetched is another one than the line after,
  // beside the other way's too, in whatever order the two are fetched; or if it is drawn for one not
  // on the board.
  it("drawn at once for a message just told of: the same line as later", () => {
    const one = msg("orch", "dev", 200);
    const two = msg("dev", "orch", 100);
    const sent = [
      { from: "orch", to: "dev", ts: NOW - 200 },
      { from: "dev", to: "orch", ts: NOW - 100 },
      { from: "orch", to: "gone", ts: NOW },
    ];
    const drawn = (edges: ReturnType<typeof lines>) => {
      const s = states();
      const lay = territoryLayout({
        ...{ objects: [...s.values()], rules: { version: 1 }, localDevice: "box", me: "alice" },
        ...{ width: 1200, flowEdges: edges },
      } as never);
      return lay.flowPaths.map((p) => [p.from, p.to, p.d]);
    };
    assert.deepEqual(shown(lines([], { sent })), ["orch->dev", "dev->orch"]);
    const at = drawn(lines([], { sent }));
    assert.equal(at.length, 2);
    assert.notEqual(at[0]?.[2], at[1]?.[2]);
    for (const fetched of [[one], [two], [one, two], [two, one]]) {
      assert.deepEqual(drawn(lines(fetched, { sent })), at);
    }
    assert.deepEqual(drawn(lines([two, one])), at);
  });

  // Fails if the person, on a line only on this computer or on one of several, or a source has no
  // line of their own; or batolin itself has one.
  it("the person and the sources have lines too", () => {
    const s = states();
    s.set("github", { seat: "github", state: "connected", undelivered: 0 } as never);
    const from = [
      msg({ kind: "person", user: null }, "dev", 4),
      msg({ kind: "person", user: "lan:alice" }, "qa", 3),
      msg({ kind: "source", name: "github" }, "dev", 2),
      msg({ kind: "system", name: "batolin" }, "dev", 0),
    ];
    assert.deepEqual(
      lines(from, { states: s }).map((e) => e.id),
      ["__person__->dev", "__person__->qa", "github->dev"],
    );
  });

  // Fails if nobody draws the board when the next line is to go, or it is drawn again for ever.
  it("when the next one goes", () => {
    const edges = lines([
      msg("orch", "dev", 60_000),
      msg("orch", "qa", 5000),
      msg("dev", "qa", 2 * QUIET_PAIR_MS),
    ]);
    assert.equal(nextQuietAt(edges, NOW), NOW + QUIET_PAIR_MS - 60_000);
    assert.equal(nextQuietAt(edges, NOW + 2 * QUIET_PAIR_MS), null);
    assert.equal(nextQuietAt([], NOW), null);
  });
});
