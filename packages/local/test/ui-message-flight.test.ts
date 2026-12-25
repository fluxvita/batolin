import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emitTargetRipple, launchSignalPulse, markSeats } from "../src/ui/page/canvas-shared.js";
import {
  createMessageFlights,
  flightLine,
  GATHER_MS,
  MAX_FLIGHTS,
  MAX_RIPPLES,
  RIPPLE_MS,
} from "../src/ui/page/message-flight.js";

// A message seen going from one seat to the other on the board (#624): what of the run log is
// drawn, when, and what is not. The time is the test's.

function board(o: { closed?: boolean } = {}) {
  let now = Date.parse("2026-12-25T12:00:00Z");
  let timers: { at: number; fn: () => void }[] = [];
  const said: string[] = [];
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
    me: () => "alice",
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
    ...{ flights, pass, since, log, conn, land: () => landing.shift()?.() },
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
  it("a Thread, batolin itself, another person: no bead, only the ripple", () => {
    const b = following();
    b.accepted("orch", "dev", { subject: "t.release.notes" });
    b.accepted("", "dev", { from: { kind: "system", name: "batolin" } });
    b.accepted("", "dev", { from: { kind: "person", user: "bob" } });
    b.accepted("", "dev", { from: null });
    b.accepted("dev", "dev");
    b.log({ type: "accepted", truncated: true });
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), []);
    b.handed("dev", "t1");
    b.handed("qa", "t1");
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["(dev)", "(qa)"]);
    b.accepted("", "dev", { from: { kind: "person", user: "alice" } });
    b.accepted("", "dev", { from: { kind: "source", name: "github" } });
    b.pass(GATHER_MS);
    assert.deepEqual(b.since(), ["__person__ > dev", "github > dev"], "these have a place");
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
  /** A layer to draw on, the frames that were asked for, and whether less motion is. */
  function layer(
    t: { after: (fn: () => void) => void; mock: typeof import("node:test").mock },
    reduced: boolean,
  ) {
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
        getTotalLength: () => 100,
        getPointAtLength: (at: number) => ({ x: at, y: 0 }),
      };
      return node;
    };
    const doc = { createElementNS: (_: string, tag: string) => make(tag) };
    const svg = make("svg");
    const box = (x: number) => ({ x, y: 0, w: 40, h: 20 });
    const pool = box(300);
    const lay = {
      anchors: new Map([
        ["a", box(0)],
        ["b", box(100)],
        ["c", pool],
        ["d", pool],
      ]),
    };
    return {
      ...{ svg: svg as never, lay: lay as never, frames },
      drawn: () => {
        const all = (n: Node): Node[] => [n, ...n.children.flatMap(all)];
        return all(svg as unknown as Node).slice(1);
      },
    };
  }

  // Fails if the bead never lands or lands twice, leaves something behind, or ripples by itself; or
  // if the number is missing, or there for a single one.
  it("a bead lands once and leaves nothing", (t) => {
    const l = layer(t, false);
    let landed = 0;
    launchSignalPulse(l.svg, l.lay, "a", "b", { count: 3, tone: "gold", onLanded: () => landed++ });
    assert.ok(l.drawn().some((n) => n.textContent === "×3"));
    assert.ok(l.drawn().some((n) => n.attrs["class"] === "fx-bead is-gold"));
    const t0 = performance.now();
    for (let i = 0; l.frames.length > 0 && i < 100; i++) l.frames.shift()?.(t0 + i * 50);
    assert.equal(landed, 1);
    assert.deepEqual(l.drawn(), []);
    launchSignalPulse(l.svg, l.lay, "a", "b");
    assert.ok(!l.drawn().some((n) => n.tag === "text"));
  });

  // Fails if one that cannot be drawn is never said to have landed: it would count for ever.
  it("a card that is not there, or both in one folded group: landed at once, nothing drawn", (t) => {
    const l = layer(t, false);
    let landed = 0;
    for (const [from, to] of [
      ["a", "gone"],
      ["gone", "a"],
      ["c", "d"],
    ] as const) {
      launchSignalPulse(l.svg, l.lay, from, to, { onLanded: () => landed++ });
    }
    launchSignalPulse(null, null, "a", "b", { onLanded: () => landed++ });
    assert.equal(landed, 4);
    assert.deepEqual(l.drawn(), []);
    assert.equal(l.frames.length, 0);
  });

  // Fails if something moves where less motion is asked for, or nothing is shown at all.
  it("less motion: the two cards marked, nothing moves", (t) => {
    const l = layer(t, true);
    let landed = 0;
    launchSignalPulse(l.svg, l.lay, "a", "b", { onLanded: () => landed++ });
    assert.equal(landed, 1);
    assert.equal(l.frames.length, 0);
    assert.deepEqual(
      l.drawn().map((n) => n.attrs["class"]),
      ["fx-seat-mark", "fx-seat-mark"],
    );
    t.mock.timers.tick(1000);
    assert.deepEqual(l.drawn(), []);
    emitTargetRipple(l.svg, l.lay, "b");
    assert.deepEqual(l.drawn(), []);
    markSeats(l.svg, l.lay, ["b", "gone"], "gold");
    assert.deepEqual(
      l.drawn().map((n) => n.attrs["class"]),
      ["fx-seat-mark is-gold"],
    );
  });
});
