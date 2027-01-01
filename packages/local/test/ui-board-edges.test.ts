import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildBoardPairEdges } from "../src/ui/page/board-edges.js";
import { launchSignalPulse } from "../src/ui/page/canvas-shared.js";
import { territoryLayout } from "../src/ui/page/graph.js";
import { activeFlowEdges, buildThreads, QUIET_PAIR_MS } from "../src/ui/page/threads.js";

const NOW = Date.parse("2027-01-01T02:00:00Z");

function makeSeat(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    seat: name,
    user: "alice",
    state: "idle",
    instance: `inst-${name}`,
    undelivered: 0,
    ...extra,
  };
}

function makeMsg(
  id: string,
  from: string,
  to: string,
  agoMs: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    ts: new Date(NOW - agoMs).toISOString(),
    subject: `seat.${to}`,
    from: { kind: "seat", name: from },
    origin: "session",
    stage: "handed",
    reply_to: null,
    refs: [],
    body: `${from} -> ${to}`,
    ...extra,
  };
}

describe("board pairwise single-line model and quiet rest filtering (#1149)", () => {
  it("merges bidirectional seat traffic into one single edge regardless of message count or direction", () => {
    const objects = [makeSeat("alpha"), makeSeat("beta")];
    const statesMap = new Map(objects.map((o) => [String(o["seat"]), o]));
    const msgs = [
      makeMsg("m1", "alpha", "beta", 60_000),
      makeMsg("m2", "beta", "alpha", 50_000, { reply_to: "m1" }),
      makeMsg("m3", "alpha", "beta", 40_000, { reply_to: "m2" }),
      makeMsg("m4", "beta", "alpha", 20_000, { reply_to: "m3", kind: "done" }),
    ];
    const threads = buildThreads(msgs as never, statesMap);
    const flows = activeFlowEdges(msgs, threads, null, statesMap, "alice", "mac", { now: NOW });
    assert.equal(flows.length, 2, "raw directed flow helper tracks both directions");

    const model = buildBoardPairEdges({
      objects,
      rules: { version: 1 },
      me: "alice",
      localDevice: "mac",
      flowEdges: flows,
      messages: msgs,
    });
    assert.equal(model.pairEdges.length, 1, "must produce strictly one pair edge");
    const edge = model.pairEdges[0];
    assert.ok(edge !== undefined);
    assert.equal(edge.pairKey, "alpha|beta");
    assert.equal(edge.ways, "both");
    assert.equal(edge.alike, true);
    assert.equal(edge.symmetry, "both_wake");
    assert.equal(edge.writtenTotal, 4);
    assert.equal(edge.directions.aToB.writtenCount, 2);
    assert.equal(edge.directions.bToA.writtenCount, 2);
    assert.equal(edge.activeNow, true);
    assert.equal(edge.atRest, true);

    const lay = territoryLayout({
      objects,
      rules: { version: 1 },
      localDevice: "mac",
      me: "alice",
      width: 960,
      flowEdges: flows,
      pairModel: model,
    });
    assert.equal(lay.boardEdges.length, 1);
    assert.equal(lay.flowPaths.length, 1);
  });

  it("distinguishes both-alike, one-way-only, wake-asymmetric, and one-way-refused pairs", () => {
    const objects = [
      makeSeat("pm", { user: "lan:alice", device_name: "alice-mac" }),
      makeSeat("worker", { user: "lan:alice", device_name: "alice-mac" }),
      makeSeat("sam-asym", { user: "lan:sam", device_name: null }),
      makeSeat("sam-oneway", { user: "lan:sam", device_name: null }),
      makeSeat("mia-passive", { user: "lan:mia", device_name: null }),
      makeSeat("blocked-peer", { user: "lan:alice", device_name: "alice-mac" }),
    ];
    const rules = {
      version: 3,
      seats: [
        {
          match: ["pm"],
          publish: { deny: ["seat.blocked-peer"] },
        },
        {
          match: ["worker"],
          publish: { allow: ["seat.pm"] },
        },
      ],
      open: [
        // Asymmetric wake: pm -> sam-asym wakes (turn), sam-asym -> pm does NOT wake (passive)
        {
          from: { match: ["pm"] },
          to: { user: "lan:sam", match: ["sam-asym"] },
          deliver: "turn",
        },
        {
          from: { user: "lan:sam", match: ["sam-asym"] },
          to: { match: ["pm"] },
          deliver: "passive",
        },
        // One way only: pm -> sam-oneway allowed (turn), reverse not opened
        {
          from: { match: ["pm"] },
          to: { user: "lan:sam", match: ["sam-oneway"] },
          deliver: "turn",
        },
        // Symmetric passive: both directions passive (neither wakes)
        {
          from: { match: ["pm"] },
          to: { user: "lan:mia", match: ["mia-passive"] },
          deliver: "passive",
        },
        {
          from: { user: "lan:mia", match: ["mia-passive"] },
          to: { match: ["pm"] },
          deliver: "passive",
        },
      ],
    };

    const model = buildBoardPairEdges({
      objects,
      rules,
      me: "lan:alice",
      localDevice: "alice-mac",
      lineRole: "owner",
    });

    const byKey = new Map(model.pairEdges.map((e) => [e.pairKey, e]));

    // 1. Asymmetric wake (pm <-> sam-asym)
    const asym = byKey.get("pm|sam-asym");
    assert.ok(asym !== undefined);
    assert.equal(asym.ways, "both");
    assert.equal(asym.alike, false, "waking vs passive must NOT look alike");
    assert.equal(asym.symmetry, "asymmetric_wake");
    assert.equal(asym.pathFrom, "pm", "oriented toward the direction that wakes");
    assert.equal(asym.pathTo, "sam-asym");
    assert.equal(asym.atRest, true, "cross-user opened line is visible at rest");
    assert.match(asym.tooltipSub, /@pm → @sam-asym: allowed, wakes \(turn\)/);
    assert.match(asym.tooltipSub, /@sam-asym → @pm: allowed, does not wake \(passive\)/);
    assert.match(asym.tooltipSub, /Written: none in the messages loaded here/);

    // 2. One way only (pm -> sam-oneway)
    const oneWay = byKey.get("pm|sam-oneway");
    assert.ok(oneWay !== undefined);
    assert.equal(oneWay.ways, "a_to_b");
    assert.equal(oneWay.alike, false);
    assert.equal(oneWay.symmetry, "one_way");
    assert.equal(oneWay.pathFrom, "pm");
    assert.equal(oneWay.pathTo, "sam-oneway");
    assert.equal(oneWay.atRest, true);
    assert.match(oneWay.tooltipHead, /One way only/);

    // 3. Symmetric passive (pm <-> mia-passive)
    const bothPassive = byKey.get("mia-passive|pm");
    assert.ok(bothPassive !== undefined);
    assert.equal(bothPassive.ways, "both");
    assert.equal(bothPassive.alike, true);
    assert.equal(bothPassive.symmetry, "both_passive");
    assert.equal(bothPassive.atRest, true);

    // 4. One way allowed, reverse explicitly refused by rule (blocked-peer -> pm allowed, pm -> blocked-peer denied)
    const refused = byKey.get("blocked-peer|pm");
    assert.ok(refused !== undefined);
    assert.equal(refused.ways, "a_to_b");
    assert.equal(refused.alike, false);
    assert.equal(refused.symmetry, "one_way_refused");
    assert.equal(refused.pathFrom, "blocked-peer");
    assert.equal(refused.pathTo, "pm");
    assert.equal(refused.atRest, true, "refused direction makes pair visible at rest");
    assert.match(refused.tooltipSub, /@pm → @blocked-peer: refused by rule/);

    // 5. Same-user one-way restriction without refusal (worker -> pm allowed, pm -> worker allowed; worker -> blocked-peer not in worker's publish.allow)
    const sameUserOneWay = byKey.get("blocked-peer|worker");
    assert.ok(sameUserOneWay !== undefined);
    assert.equal(sameUserOneWay.symmetry, "one_way");
    assert.equal(sameUserOneWay.atRest, false, "non-refused same-person line stays quiet at rest");
  });

  it("keeps a 15-seat + 2-colleague board quiet at rest with one summary sentence", () => {
    const ownNames = Array.from({ length: 11 }, (_, i) => `dev-${String(i + 1).padStart(2, "0")}`);
    const objects = [
      ...ownNames.map((n, idx) =>
        makeSeat(n, {
          user: "lan:alice",
          device_name: "alice-mac",
          state: idx === 0 ? "working" : "idle",
        }),
      ),
      makeSeat("sam-api", { user: "lan:sam", device_name: null }),
      makeSeat("sam-qa", { user: "lan:sam", device_name: null }),
      makeSeat("mia-ui", { user: "lan:mia", device_name: null }),
      makeSeat("mia-ops", { user: "lan:mia", device_name: null }),
    ];
    const statesMap = new Map(objects.map((o) => [String(o["seat"]), o]));

    // 1 active conversation going on now (`dev-01 <-> dev-02`), 2 cross-user open gates, 1 runtime refusal (`dev-03 -> dev-04`)
    const msgs = [
      makeMsg("m-act-1", "dev-01", "dev-02", 45_000),
      makeMsg("m-act-2", "dev-02", "dev-01", 20_000, { reply_to: "m-act-1" }),
      makeMsg("m-old-1", "dev-05", "dev-06", 35 * 60_000, { kind: "done" }),
      makeMsg("m-rej-1", "dev-03", "dev-04", 90_000),
    ];
    const threads = buildThreads(msgs as never, statesMap);
    const flows = activeFlowEdges(msgs, threads, null, statesMap, "lan:alice", "alice-mac", {
      now: NOW,
    });

    const rules = {
      version: 3,
      open: [
        {
          from: { match: ["dev-01"] },
          to: { user: "lan:sam", match: ["sam-api"] },
          deliver: "turn",
        },
        {
          from: { user: "lan:mia", match: ["mia-ui"] },
          to: { match: ["dev-01"] },
          deliver: "passive",
        },
      ],
    };

    const model = buildBoardPairEdges({
      objects,
      rules,
      me: "lan:alice",
      localDevice: "alice-mac",
      line: "big-team",
      lineRole: "owner",
      flowEdges: flows,
      messages: msgs,
      rejectedMessages: [
        {
          type: "rejected",
          messageId: "m-rej-1",
          line: "big-team",
          seat: "dev-04",
          reason: "not_allowed",
          from: "dev-03",
        },
      ],
    });

    // 11 own seats have 55 mutual pairs, yet at rest ONLY the 4 high-signal pairs appear!
    assert.equal(model.stats.ownSeatCount, 11);
    assert.ok(model.pairEdges.length >= 57);
    const atRestKeys = model.pairEdges
      .filter((e) => e.atRest)
      .map((e) => e.pairKey)
      .sort();
    assert.deepEqual(atRestKeys, [
      "dev-01|dev-02", // going on now
      "dev-01|mia-ui", // opened from another person
      "dev-01|sam-api", // opened to another person
      "dev-03|dev-04", // refused delivery
    ]);
    assert.match(model.restSummary, /Your seats may.*write to each other/);
  });

  it("keeps what is allowed strictly separate from what has been written", () => {
    const objects = [makeSeat("alpha"), makeSeat("beta"), makeSeat("gamma")];
    const statesMap = new Map(objects.map((o) => [String(o["seat"]), o]));

    // Historical message went between beta and gamma BEFORE rules isolated gamma from beta
    const msgs = [makeMsg("m-before", "beta", "gamma", 25 * 60_000, { kind: "done" })];
    const threads = buildThreads(msgs as never, statesMap);
    const flows = activeFlowEdges(msgs, threads, null, statesMap, "alice", "mac", { now: NOW });

    const rules = {
      version: 1,
      seats: [
        // beta can only write to alpha now; gamma can only write to alpha now
        { match: ["beta"], publish: { allow: ["seat.alpha"] } },
        { match: ["gamma"], publish: { allow: ["seat.alpha"] } },
      ],
    };

    const model = buildBoardPairEdges({
      objects,
      rules,
      me: "alice",
      localDevice: "mac",
      flowEdges: flows,
      messages: msgs,
    });
    const byKey = new Map(model.pairEdges.map((e) => [e.pairKey, e]));

    // 1. alpha <-> beta: nothing written in loaded messages, yet allowed both ways
    const ab = byKey.get("alpha|beta");
    assert.ok(ab !== undefined);
    assert.equal(ab.ways, "both");
    assert.equal(ab.hasWritten, false);
    assert.match(ab.tooltipSub, /Allowed both ways/);
    assert.match(ab.tooltipSub, /Written: none in the messages loaded here/);

    // 2. beta <-> gamma: message WAS written earlier, yet current rules do NOT allow either way
    const bg = byKey.get("beta|gamma");
    assert.ok(bg !== undefined);
    assert.equal(bg.ways, "none");
    assert.equal(bg.symmetry, "disallowed_history");
    assert.equal(bg.hasWritten, true);
    assert.match(bg.tooltipSub, /Not allowed by current rules/);
    assert.match(bg.tooltipSub, /Written: 1 earlier/);
  });

  it("flies reverse beads from end to start along the single merged SVG path", () => {
    const transforms: string[] = [];
    const classes = new Set<string>();
    const fakeDoc = {
      createElementNS(_ns: string, tag: string) {
        return {
          tag,
          children: [] as unknown[],
          attrs: {} as Record<string, string>,
          textContent: "",
          setAttribute(k: string, v: string) {
            this.attrs[k] = v;
            if (k === "transform") transforms.push(v);
          },
          append(...nodes: unknown[]) {
            this.children.push(...nodes);
          },
          remove() {},
        };
      },
    };
    const fakeFx = {
      ownerDocument: fakeDoc,
      append() {},
    };
    const fakePath = {
      classList: {
        add: (...c: string[]) => {
          for (const x of c) classes.add(x);
        },
        remove: (...c: string[]) => {
          for (const x of c) classes.delete(x);
        },
      },
      getTotalLength: () => 200,
      getPointAtLength: (d: number) => ({ x: d, y: 10 }),
    };

    const g = globalThis as unknown as {
      requestAnimationFrame?: unknown;
      performance: unknown;
    };
    const origRaf = g.requestAnimationFrame;
    const origPerf = g.performance;
    let rafCb: ((t: number) => void) | null = null;
    g.requestAnimationFrame = (cb: (t: number) => void) => {
      rafCb = cb;
      return 1;
    };
    g.performance = {
      now: () => 1000,
    };
    try {
      let landed = false;
      launchSignalPulse(fakeFx as never, () => ({ path: fakePath as never, reverse: true }), {
        onLanded: () => {
          landed = true;
        },
      });
      // At t=0 in reverse mode, bead starts at end of path (x = 200.0) and moves toward start (x = 0.0)
      assert.equal(transforms[0], "translate(200.0 10.0)");
      assert.ok(classes.has("is-carrying"));
      assert.ok(rafCb !== null);
      (rafCb as (t: number) => void)(1450); // halfway (p = 0.5 -> e = 0.5 -> x = 100.0)
      assert.equal(transforms[1], "translate(100.0 10.0)");
      (rafCb as (t: number) => void)(1950); // finished (p = 1)
      assert.equal(landed, true);
      assert.equal(classes.has("is-carrying"), false);
    } finally {
      g.requestAnimationFrame = origRaf;
      g.performance = origPerf;
    }
  });

  it("quiet fade timer still clears ordinary pairs after QUIET_PAIR_MS", () => {
    const objects = [makeSeat("alpha"), makeSeat("beta")];
    const statesMap = new Map(objects.map((o) => [String(o["seat"]), o]));
    const msgs = [makeMsg("m-q", "alpha", "beta", QUIET_PAIR_MS + 1500, { kind: "done" })];
    const threads = buildThreads(msgs as never, statesMap);
    const flows = activeFlowEdges(msgs, threads, null, statesMap, "alice", "mac", { now: NOW });
    const model = buildBoardPairEdges({
      objects,
      rules: { version: 1 },
      me: "alice",
      localDevice: "mac",
      flowEdges: flows,
      messages: msgs,
    });
    assert.equal(model.pairEdges.length, 1);
    assert.equal(model.pairEdges[0]?.atRest, false);
    assert.equal(model.pairEdges[0]?.quietMs, 1500);
  });

  it("says rules are not loaded and claims nothing about who may write to whom when rules are null", () => {
    const objects = [
      makeSeat("alpha"),
      makeSeat("beta"),
      makeSeat("gamma"),
      makeSeat("sam-core", { user: "lan:sam", device_name: null }),
    ];
    const statesMap = new Map(objects.map((o) => [String(o["seat"]), o]));

    // 1. Idle seats with rules: null -> zero speculative pair edges and honest restSummary
    const idleUnloaded = buildBoardPairEdges({
      objects,
      rules: null,
      me: "alice",
      localDevice: "mac",
    });
    assert.equal(idleUnloaded.pairEdges.length, 0, "must not assume default allow when rules=null");
    assert.equal(idleUnloaded.restSummary, "Rules are not loaded.");
    assert.doesNotMatch(idleUnloaded.restSummary, /may.*write|allowed|wakes/i);

    // 2. Observed active traffic + earlier traffic with rules: null -> draws only observed pairs
    //    with neutral rules_unloaded state and claims zero permission either way
    const msgs = [
      makeMsg("m-live", "alpha", "beta", 20_000),
      makeMsg("m-old", "beta", "gamma", 25 * 60_000, { kind: "done" }),
    ];
    const threads = buildThreads(msgs as never, statesMap);
    const flows = activeFlowEdges(msgs, threads, null, statesMap, "alice", "mac", { now: NOW });
    const activeUnloaded = buildBoardPairEdges({
      objects,
      rules: null,
      me: "alice",
      localDevice: "mac",
      flowEdges: flows,
      messages: msgs,
    });
    assert.equal(activeUnloaded.restSummary, "Rules are not loaded.");
    assert.deepEqual(
      activeUnloaded.pairEdges.map((e) => e.pairKey),
      ["alpha|beta", "beta|gamma"],
    );
    for (const edge of activeUnloaded.pairEdges) {
      assert.equal(edge.ways, "unknown");
      assert.equal(edge.symmetry, "rules_unloaded");
      assert.equal(edge.directions.aToB.effect, "unknown");
      assert.equal(edge.directions.bToA.effect, "unknown");
      assert.equal(edge.directions.aToB.allowed, false);
      assert.equal(edge.directions.bToA.allowed, false);
      assert.equal(edge.directions.aToB.denied, false);
      assert.equal(edge.directions.bToA.denied, false);
      assert.match(edge.tooltipHead, /Rules not loaded/);
      assert.match(edge.tooltipSub, /^Rules not loaded — /);
      assert.doesNotMatch(edge.tooltipHead, /allowed|wakes|not allowed|refused/i);
      assert.doesNotMatch(edge.tooltipSub, /allowed|wakes|refused by rule/i);
    }
    assert.equal(activeUnloaded.pairEdges[0]?.atRest, true);
    assert.equal(activeUnloaded.pairEdges[1]?.atRest, false);
  });
});
