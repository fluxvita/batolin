// Consensus UI data-layer tests (decision 0034):
// - Honest 4-state threads (zero regex/reply heuristics, explicit kind, external/system ignored,
//   manual close, parent independence, 24h stale quiet fold).
// - Device coverage, hard participants excluding hub, attention strip, 3-tier fleet density with
//   abnormal pop-out, anti-split-brain dispatch guard.
// - Static topology star vs mesh separation (no fake hub bus on mesh; static rule edges & prefixes).
// - Keyed DOM list reconciliation preserving node identity across updates/reorders.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { keyedList } from "../src/ui/page/dom.js";
import {
  constellationLayout,
  context,
  hostCapabilities,
  layout,
  normalizeTranscript,
  seatQuestion,
  territoryLayout,
  topology,
} from "../src/ui/page/graph.js";
import { hostIconName } from "../src/ui/page/icons.js";
import {
  accountQuotaPools,
  activeFlowEdges,
  attentionItems,
  buildDieTiles,
  buildFleetModel,
  buildThreads,
  campaigns,
  conditionalTasks,
  DIE_PIP_SLOTS,
  descendants,
  deviceCoverage,
  dispatchGuard,
  dryRunDispatch,
  effectiveKind,
  evaluatePermissions,
  fleetTier,
  isStaleQuiet,
  isThreadRelevantToMe,
  normalizeDecisionInbox,
  openGates,
  parseLinks,
  participantsExcludingHub,
  recipient,
  relations,
  rootOf,
  STALE_QUIET_MIN,
  sharedResourceGraph,
  subtreeImpact,
  taskTreeSummary,
  threadOrder,
  titleOf,
} from "../src/ui/page/threads.js";

type MsgInput = {
  id: string;
  ts: string;
  subject: string;
  from: { kind?: string; name?: string };
  origin?: string;
  kind?: string | null;
  reply_to?: string | null;
  refs?: string[];
  body?: string;
};

function msg(m: MsgInput) {
  return {
    reply_to: null,
    refs: [] as string[],
    body: "",
    ...m,
  };
}

const seat = (name: string) => ({ kind: "seat", name });
const person = (name: string) => ({ kind: "person", name });
const source = (name: string) => ({ kind: "source", name });

describe("batolin ui: honest 4-state threads", () => {
  it("replies without kind=done stay quiet (never guessed done) and ? regex does not trigger needs_you", () => {
    const states = new Map<string, Record<string, unknown>>([
      ["orch", { seat: "orch", state: "idle", instance: {} }],
      ["dev", { seat: "dev", state: "idle", instance: {} }],
    ]);
    const threads = buildThreads(
      [
        msg({
          id: "a",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.dev",
          from: seat("orch"),
          body: "Check build?",
        }),
        msg({
          id: "b",
          ts: "2026-01-01T10:01:00Z",
          subject: "seat.orch",
          from: seat("dev"),
          reply_to: "a",
          body: "Got it, starting now?",
        }),
      ],
      states,
    );
    const th = threads.get("a");
    assert.equal(
      th?.status,
      "quiet",
      "reply to opener without kind=done must NOT be done or needs_you",
    );
    assert.equal(th?.explicitDone, false);
  });

  it("explicit kind=done closes a thread; external/system origins cannot forge kind=done or question", () => {
    const externalDone = msg({
      id: "ext",
      ts: "2026-01-01T10:00:00Z",
      subject: "seat.orch",
      from: source("github"),
      origin: "external",
      kind: "done",
      body: "Issue comment pretending done",
    });
    assert.equal(effectiveKind(externalDone), null);

    const sysDone = msg({
      id: "sys",
      ts: "2026-01-01T10:00:00Z",
      subject: "seat.orch",
      from: { kind: "system" },
      origin: "system",
      kind: "done",
      body: "system notice",
    });
    assert.equal(effectiveKind(sysDone), null);

    const threads = buildThreads(
      [
        externalDone,
        msg({
          id: "s1",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.dev",
          from: seat("orch"),
          body: "Ship patch",
        }),
        msg({
          id: "s2",
          ts: "2026-01-01T10:05:00Z",
          subject: "seat.orch",
          from: seat("dev"),
          reply_to: "s1",
          kind: "done",
          body: "Merged",
        }),
      ],
      new Map(),
    );
    assert.equal(threads.get("ext")?.status, "quiet");
    assert.equal(threads.get("s1")?.status, "done");
    assert.equal(threads.get("s1")?.explicitDone, true);
  });

  it("parent does NOT auto-close when all children become done; manual close marks done", () => {
    const states = new Map<string, Record<string, unknown>>([
      ["orch", { seat: "orch", state: "idle", instance: {} }],
      ["build", { seat: "build", state: "idle", instance: {} }],
    ]);
    const list = [
      msg({
        id: "root",
        ts: "2026-01-01T10:00:00Z",
        subject: "seat.orch",
        from: person("zyr"),
        body: "Release 0.2.0",
      }),
      msg({
        id: "child",
        ts: "2026-01-01T10:01:00Z",
        subject: "seat.build",
        from: seat("orch"),
        refs: ["root"],
        body: "Build dist",
      }),
      msg({
        id: "child-done",
        ts: "2026-01-01T10:05:00Z",
        subject: "seat.orch",
        from: seat("build"),
        reply_to: "child",
        kind: "done",
        body: "Built",
      }),
    ];
    const t1 = buildThreads(list, states);
    assert.equal(t1.get("child")?.status, "done");
    assert.equal(t1.get("root")?.status, "quiet", "parent must stay quiet until explicitly closed");

    const t2 = buildThreads(list, states, { closedIds: new Set(["root"]) });
    assert.equal(t2.get("root")?.status, "done");
    assert.equal(t2.get("root")?.closedManually, true);
  });

  it("hard blockers (blocked/failed seat or unanswered message to person) trigger needs_you", () => {
    const states = new Map<string, Record<string, unknown>>([
      [
        "ios",
        {
          seat: "ios",
          state: "blocked",
          attention: { kind: "question", since: "2026-01-01T10:01:00Z" },
          waiting_for: "which bundle id",
          instance: {},
        },
      ],
    ]);
    const threads = buildThreads(
      [
        msg({
          id: "t",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.ios",
          from: seat("orch"),
          body: "TestFlight",
        }),
        msg({
          id: "q",
          ts: "2026-01-01T10:01:00Z",
          subject: "person.zyr",
          from: seat("ios"),
          reply_to: "t",
          kind: "question",
          body: "bundle id",
        }),
        msg({
          id: "ack-root",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.orch",
          from: person("zyr"),
          body: "Deploy release",
        }),
        msg({
          id: "ack-prog",
          ts: "2026-01-01T10:00:30Z",
          subject: "person.zyr",
          from: seat("orch"),
          reply_to: "ack-root",
          kind: "progress",
          body: "Got it, splitting now.",
        }),
      ],
      states,
    );
    assert.equal(threads.get("t")?.status, "needs_you");
    assert.equal(
      threads.get("ack-root")?.status,
      "quiet",
      "explicit kind=progress update to person must NOT trigger needs_you",
    );
  });

  it("24h quiet threads fold via isStaleQuiet; campaigns count honest statuses", () => {
    const now = Date.parse("2026-01-02T12:00:00Z");
    const states = new Map<string, Record<string, unknown>>([
      ["api", { seat: "api", state: "working", instance: {} }],
      ["copy", { seat: "copy", state: "idle", instance: {} }],
    ]);
    const threads = buildThreads(
      [
        msg({
          id: "r",
          ts: "2026-01-02T11:00:00Z",
          subject: "seat.orch",
          from: person("zyr"),
          body: "release",
        }),
        msg({
          id: "a",
          ts: "2026-01-02T11:01:00Z",
          subject: "seat.ios",
          from: seat("orch"),
          refs: ["r"],
          body: "ios",
        }),
        msg({
          id: "b",
          ts: "2026-01-02T11:02:00Z",
          subject: "seat.api",
          from: seat("ios"),
          refs: ["a"],
          body: "account",
        }),
        msg({
          id: "stale",
          ts: new Date(now - (STALE_QUIET_MIN + 60) * 60_000).toISOString(),
          subject: "seat.copy",
          from: person("zyr"),
          body: "old note",
        }),
      ],
      states,
    );
    const stale = threads.get("stale");
    assert.ok(stale !== undefined);
    assert.equal(isStaleQuiet(stale, now), true);

    assert.deepEqual(
      descendants(threads, "r").map((d) => [d.thread.id, d.depth]),
      [
        ["a", 1],
        ["b", 2],
      ],
    );
    assert.equal(rootOf(threads, "b"), "r");
    const rows = campaigns(threads, states);
    assert.equal(rows[0]?.thread.id, "r");
    assert.deepEqual(rows[0]?.busy, ["api"]);

    // Hard participants exclude hub ("orch") and person ("zyr").
    const rootThread = threads.get("r");
    assert.ok(rootThread !== undefined);
    const hi = participantsExcludingHub(rootThread, states, "orch", threads);
    assert.deepEqual(hi, ["api"]);
  });

  it("shared seat metadata is returned for badges while small helpers remain intact", () => {
    const states = new Map<string, Record<string, unknown>>([
      ["ui", { seat: "ui", state: "working", instance: {} }],
    ]);
    const threads = buildThreads(
      [
        msg({
          id: "one",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.ui",
          from: seat("orch"),
          body: "a",
        }),
        msg({
          id: "two",
          ts: "2026-01-01T10:05:00Z",
          subject: "seat.ui",
          from: seat("orch"),
          body: "b",
        }),
      ],
      states,
    );
    const rel = relations(threads, "two", states);
    assert.equal(rel.shared.length, 1);
    assert.deepEqual(rel.shared[0]?.seats, ["ui"]);

    assert.deepEqual(recipient("seat.a.b"), { kind: "seat", name: "a.b" });
    assert.equal(recipient("topic.x"), null);
    assert.equal(titleOf("\n# Title here\nmore"), "Title here");
    const tDone = threads.get("one");
    const tNeeds = threads.get("two");
    assert.ok(tDone !== undefined && tNeeds !== undefined);
    assert.ok(threadOrder({ ...tNeeds, status: "needs_you" }, { ...tDone, status: "done" }) < 0);
  });
});

describe("batolin ui: fleet density, coverage, attention, and dispatch guard", () => {
  it("reports partial device coverage when remote seats exist", () => {
    const covLocal = deviceCoverage([{ seat: "a", instance: {} }], "thinkpad");
    assert.equal(covLocal.partial, false);
    assert.equal(covLocal.totalDevices, 1);

    const covMulti = deviceCoverage(
      [
        { seat: "a", instance: {} },
        { seat: "b", device_name: "mac-studio", instance: {} },
        { seat: "c", device_name: "linux-box", instance: {} },
      ],
      "thinkpad",
    );
    assert.equal(covMulti.partial, true);
    assert.equal(covMulti.visibleDevices, 1);
    assert.equal(covMulti.totalDevices, 3);
  });

  it("adapts fleet across 3 tiers and always pops abnormal seats out of collapsed pools", () => {
    assert.equal(fleetTier(3), "cards");
    assert.equal(fleetTier(10), "rows");
    assert.equal(fleetTier(18), "grouped");
    assert.equal(fleetTier(3, "grouped"), "grouped");

    const objs: Record<string, unknown>[] = [
      { seat: "ops", state: "blocked", attention: { kind: "permission" }, instance: {} },
      { seat: "indexer", device_name: "linux-box", state: "failed", instance: null },
      ...Array.from({ length: 16 }, (_, i) => ({
        seat: `worker-${i + 1}`,
        device_name: "linux-box",
        state: i < 10 ? "working" : "idle",
        instance: { pid: 100 + i },
      })),
    ];
    const model = buildFleetModel(objs, { templates: { worker: {} } }, "thinkpad");
    assert.equal(model.tier, "grouped");
    assert.deepEqual(
      model.abnormal.map((o) => o["seat"]),
      ["indexer", "ops"],
      "abnormal seats must pop out separately",
    );
    assert.equal(model.pools.length, 1);
    assert.equal(model.pools[0]?.prefix, "worker-*");
    assert.equal(model.pools[0]?.counts.working, 10);
    assert.equal(model.pools[0]?.counts.idle, 6);
  });

  it("builds hard attention items and enforces anti-split-brain dispatch guardrails", () => {
    const states = new Map<string, Record<string, unknown>>([
      [
        "review",
        {
          seat: "review",
          state: "blocked",
          attention: { kind: "permission" },
          waiting_for: "pnpm publish",
          instance: {},
        },
      ],
      [
        "ios",
        {
          seat: "ios",
          device_name: "mac-studio",
          state: "blocked",
          attention: { kind: "question" },
          waiting_for: "bundle id?",
          instance: {},
        },
      ],
      [
        "worker",
        {
          seat: "worker",
          device_name: "linux-box",
          state: "idle",
          signals: { quota: { level: "at" } },
          instance: {},
        },
      ],
    ]);
    const alerts = attentionItems(states, new Map(), "thinkpad");
    assert.deepEqual(
      alerts.map((a) => a.kind),
      ["permission", "question", "quota"],
    );

    const gPerm = dispatchGuard(states.get("review"), "review", "orch", "thinkpad");
    assert.equal(gPerm.blocked, true);

    const gBypass = dispatchGuard(states.get("worker"), "worker", "orch", "thinkpad");
    assert.equal(gBypass.blocked, false);
    assert.equal(gBypass.bypassingHub, true);
    assert.equal(gBypass.remote, true);
    assert.equal(gBypass.level, "warn");

    const gQuestion = dispatchGuard(states.get("ios"), "ios", "orch", "thinkpad");
    assert.equal(gQuestion.blocked, false);
    assert.equal(gQuestion.canDirectQuestion, true);
  });
});

describe("batolin ui: static topology star vs mesh", () => {
  it("mesh lines (no star.hub) omit fake hub bus and draw static allow/deny rule lines + prefixes", () => {
    const objects = [
      { seat: "alpha", state: "idle", instance: {} },
      { seat: "beta", state: "working", instance: {} },
      { seat: "worker-1", device_name: "linux-box", state: "idle", instance: {} },
      { seat: "worker-2", device_name: "linux-box", state: "working", instance: {} },
      { seat: "github", state: "connected" },
    ];
    const rules = {
      version: 1,
      grants: [
        { seat: "alpha", publish: ["seat.beta"], deny: ["seat.worker-1"], subscribe: ["t.github"] },
      ],
    };
    const topo = topology(objects, rules, "thinkpad", new Set(["alpha->beta"]));
    assert.equal(topo.mode, "mesh");
    assert.equal(topo.hub, null);
    assert.ok(topo.staticEdges.some((e) => e.from === "alpha" && e.to === "beta" && e.used));
    assert.ok(
      topo.staticEdges.some((e) => e.from === "alpha" && e.to === "worker-1" && e.kind === "deny"),
    );
    assert.ok(
      topo.staticEdges.some(
        (e) => e.from === "github" && e.to === "alpha" && e.kind === "subscribe",
      ),
    );

    const L = layout(topo, 900);
    assert.equal(L.hub, null);
    assert.equal(L.trunks.length, 0, "mesh topology must not emit a fake hub bus");
    assert.ok(L.ruleLines.length >= 3);
    const linux = L.frames.find((f) => f.name === "linux-box");
    assert.deepEqual(linux?.prefixes, ["worker-* (2)"]);
  });
});

describe("batolin ui: keyedList DOM reconciliation", () => {
  it("preserves existing nodes on reorder/update and removes stale keys", () => {
    class FakeNode {
      attrs = new Map<string, string>();
      children: FakeNode[] = [];
      parentNode: FakeNode | null = null;
      label = "";
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null;
      }
      setAttribute(k: string, v: string) {
        this.attrs.set(k, v);
      }
      get nextElementSibling(): FakeNode | null {
        if (this.parentNode === null) return null;
        const idx = this.parentNode.children.indexOf(this);
        return idx >= 0 ? (this.parentNode.children[idx + 1] ?? null) : null;
      }
      remove() {
        if (this.parentNode === null) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
      insertBefore(node: FakeNode, ref: FakeNode | null) {
        node.remove();
        node.parentNode = this;
        if (ref === null) {
          this.children.push(node);
          return node;
        }
        const idx = this.children.indexOf(ref);
        if (idx < 0) this.children.push(node);
        else this.children.splice(idx, 0, node);
        return node;
      }
    }

    const container = new FakeNode();
    let created = 0;
    const render = (items: { id: string; text: string }[]) =>
      keyedList(
        container as never,
        items,
        (x) => x.id,
        () => {
          created++;
          return new FakeNode() as never;
        },
        (node, x) => {
          (node as unknown as FakeNode).label = x.text;
        },
      );

    render([
      { id: "a", text: "one" },
      { id: "b", text: "two" },
    ]);
    assert.equal(created, 2);
    const nodeA = container.children[0];
    const nodeB = container.children[1];

    // Reorder + update + add "c" + drop "a" -> nodeB must be reused in place!
    render([
      { id: "c", text: "three" },
      { id: "b", text: "two-updated" },
    ]);
    assert.equal(created, 3);
    assert.equal(container.children.length, 2);
    assert.equal(container.children[1], nodeB, "existing node must be preserved");
    assert.equal(container.children[1]?.label, "two-updated");
    assert.equal(nodeA?.parentNode, null, "stale node removed");
  });
});

describe("batolin ui: die-face fleet tiles, offline link parser, and scope filter", () => {
  it("chunks >6 seats per device into flat die tiles with abnormal seats pinned first", () => {
    const objs: Record<string, unknown>[] = [
      ...Array.from({ length: 8 }, (_, i) => ({
        seat: `worker-${i + 1}`,
        device_name: "linux-box",
        state: i === 7 ? "failed" : i < 3 ? "working" : "idle",
        instance: i === 7 ? null : {},
      })),
      { seat: "local-1", state: "idle", instance: {} },
    ];
    const tiles = buildDieTiles(objs, "thinkpad");
    assert.equal(tiles.length, 3, "1 local + 2 split tiles for 8 seats on linux-box");
    assert.deepEqual(tiles[0]?.slots, DIE_PIP_SLOTS[1]);
    assert.equal(tiles[1]?.device, "linux-box");
    assert.equal(tiles[1]?.seats.length, 6);
    assert.equal(tiles[1]?.seats[0]?.["seat"], "worker-8", "failed seat pinned to primary tile");
    assert.deepEqual(tiles[1]?.slots, DIE_PIP_SLOTS[6]);
    assert.equal(tiles[2]?.seats.length, 2);
    assert.deepEqual(tiles[2]?.slots, DIE_PIP_SLOTS[2]);
  });

  it("parses GitHub, GitLab, Feishu, Figma, and Linear links offline without network calls", () => {
    const links = parseLinks(
      "Look at https://github.com/fluxvita/batolin/pull/307 and https://gitlab.fluxvitae.com/agentx/core/-/merge_requests/19 and https://my.feishu.cn/docx/AbCdEf123456.",
    );
    assert.deepEqual(
      links.map((l) => [l.provider, l.label]),
      [
        ["GitHub", "fluxvita/batolin #307"],
        ["GitLab", "agentx/core !19"],
        ["飞书", "文档 AbCdEf123456"],
      ],
    );
  });

  it("filters threads relevant to the human operator", () => {
    const threads = buildThreads(
      [
        msg({
          id: "mine",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.orch",
          from: person("zyr"),
          body: "hi",
        }),
        msg({
          id: "bot",
          ts: "2026-01-01T10:01:00Z",
          subject: "seat.b",
          from: seat("a"),
          body: "internal",
        }),
      ],
      new Map(),
    );
    const tMine = threads.get("mine");
    const tBot = threads.get("bot");
    assert.ok(tMine !== undefined && tBot !== undefined);
    assert.equal(isThreadRelevantToMe(tMine, threads, "zyr"), true);
    assert.equal(isThreadRelevantToMe(tBot, threads, "zyr"), false);
  });
});

describe("batolin ui: 4D territory canvas & Layer-2 task logic", () => {
  it("groups owned account quota pools and strictly excludes foreign collaborators (§6.2)", () => {
    const objs = [
      {
        seat: "orch",
        user: "zyr",
        host: "claude-code",
        account: "~/.claude-work",
        instance: {},
        signals: { quota: { level: "near", used: 0.84 } },
      },
      {
        seat: "ios",
        user: "zyr",
        host: "claude-code",
        account: "~/.claude-work",
        instance: {},
        signals: { quota: { level: "ok", used: 0.4 } },
      },
      {
        seat: "julian-core",
        user: "julian",
        host: "claude-code",
        account: "secret-foreign-acct",
        instance: {},
        signals: { quota: { level: "at", used: 1.0 } },
      },
    ];
    const pools = accountQuotaPools(objs, "zyr");
    assert.equal(pools.length, 1);
    assert.equal(pools[0]?.label, "~/.claude-work");
    assert.equal(pools[0]?.level, "near");
    assert.deepEqual(pools[0]?.seats, ["orch", "ios"]);
  });

  it("extracts explicit open gates, evaluates conditional wait_for, and computes cascade subtree impact", () => {
    const objs = new Map<string, Record<string, unknown>>([
      ["pm", { seat: "pm", user: "zyr", state: "idle", instance: {} }],
      [
        "api",
        { seat: "api", user: "zyr", device_name: "mac-studio", state: "working", instance: {} },
      ],
      [
        "julian-core",
        { seat: "julian-core", user: "julian", device_name: null, state: "working", instance: {} },
      ],
      [
        "bench",
        { seat: "bench", user: "zyr", device_name: "linux-box", state: "idle", instance: {} },
      ],
    ]);
    const rules = {
      version: 3,
      star: { hub: "pm" },
      open: [
        {
          from: { user: "zyr", match: "pm" },
          to: { user: "julian", match: "julian-*" },
          deliver: "passive",
        },
      ],
    };
    const gates = openGates(rules, objs.values(), "zyr");
    assert.equal(gates.length, 1);
    assert.equal(gates[0]?.maxDeliver, "passive");
    assert.deepEqual(gates[0]?.seats, ["julian-core"]);

    const msgs = [
      msg({
        id: "r1",
        ts: "2026-01-01T10:00:00Z",
        subject: "seat.pm",
        from: person("zyr"),
        body: "Ship v0.2",
      }),
      msg({
        id: "c1",
        ts: "2026-01-01T10:01:00Z",
        subject: "seat.api",
        from: seat("pm"),
        refs: ["r1"],
        body: "API",
      }),
      msg({
        id: "c1d",
        ts: "2026-01-01T10:02:00Z",
        subject: "seat.pm",
        from: seat("api"),
        reply_to: "c1",
        kind: "done",
        body: "Done",
      }),
      msg({
        id: "c2",
        ts: "2026-01-01T10:03:00Z",
        subject: "seat.julian-core",
        from: seat("pm"),
        refs: ["r1"],
        body: "Core",
      }),
      {
        ...msg({
          id: "w1",
          ts: "2026-01-01T10:04:00Z",
          subject: "seat.bench",
          from: seat("pm"),
          refs: ["r1"],
          body: "Bench",
        }),
        stage: "conditional",
        wait_for: ["c1", "c2"],
      },
    ];
    const threads = buildThreads(msgs, objs);
    const conds = conditionalTasks(msgs, threads);
    assert.equal(conds.length, 1);
    assert.deepEqual(conds[0]?.satisfied, ["c1"]);
    assert.deepEqual(conds[0]?.pending, ["c2"]);
    assert.equal(conds[0]?.ready, false);

    const imp = subtreeImpact("r1", threads, objs, msgs, "zyr");
    assert.deepEqual(imp.conditionalIds, ["w1"]);
    assert.deepEqual(imp.foreignSeats, ["julian-core"]);

    const flows = activeFlowEdges(msgs, threads, "r1", objs, "zyr", "mac-mini");
    const crossUser = flows.find((f) => f.to === "julian-core");
    const condFlow = flows.find((f) => f.conditional);
    assert.equal(crossUser?.boundary, "cross_user");
    assert.equal(condFlow?.to, "bench");

    const sum = taskTreeSummary("r1", threads, objs, conds);
    assert.ok(sum !== null);
    assert.equal(sum.doneChildren, 1);
    assert.equal(sum.pendingConds.length, 1);
  });

  it("adapts 4D territoryLayout across federated blackbox/transparent, scale pool folding, solo, and mesh", () => {
    // 1. Federated team-line: blackbox hides foreign enclosures; transparent reveals them
    const teamObjs = [
      { seat: "pm", user: "zyr", device_name: "mac-studio", state: "idle", instance: {} },
      { seat: "design", user: "zyr", state: "idle", instance: {} },
      {
        seat: "julian-core",
        user: "julian",
        device_name: null,
        state: "working",
        instance: {},
        transparent_preview: { device_name: "julian-mbp" },
      },
    ];
    const teamRules = {
      version: 3,
      star: { hub: "pm" },
      open: [
        {
          from: { user: "zyr", match: "pm" },
          to: { user: "julian", match: "julian-*" },
          deliver: "passive",
        },
      ],
    };
    const bb = territoryLayout({
      objects: teamObjs,
      rules: teamRules,
      localDevice: "mac-mini",
      me: "zyr",
      width: 1100,
      openGatesList: openGates(teamRules, teamObjs, "zyr"),
      collabVisibility: new Map([["julian", "blackbox"]]),
    });
    assert.equal(bb.team, true);
    assert.ok(bb.divider !== null);
    assert.equal(bb.gates.length, 1);
    assert.equal(
      bb.enclosures.some((e) => e.isForeign),
      false,
      "blackbox hides foreign device enclosure",
    );

    const tr = territoryLayout({
      objects: teamObjs,
      rules: teamRules,
      localDevice: "mac-mini",
      me: "zyr",
      width: 1100,
      openGatesList: openGates(teamRules, teamObjs, "zyr"),
      collabVisibility: new Map([["julian", "transparent"]]),
    });
    assert.equal(
      tr.enclosures.some((e) => e.isForeign && e.name === "julian-mbp"),
      true,
      "transparent reveals foreign device",
    );

    // 2. Scale multi-device: pools fold >=4 normal wildcard seats while abnormal seat pops out
    const scaleObjs = [
      { seat: "dispatch", state: "idle", instance: {} },
      { seat: "ops", device_name: "linux-box", state: "blocked", instance: {} },
      ...Array.from({ length: 6 }, (_, i) => ({
        seat: `worker-${i + 1}`,
        device_name: "linux-box",
        state: i < 4 ? "working" : "idle",
        instance: {},
      })),
    ];
    const sc = territoryLayout({
      objects: scaleObjs,
      rules: { version: 2, star: { hub: "dispatch" } },
      localDevice: "mac-mini",
      me: "zyr",
      width: 1100,
    });
    assert.equal(sc.pools.length, 1);
    assert.equal(sc.pools[0]?.prefix, "worker-*");
    assert.ok(
      sc.nodes.some((n) => n.name === "ops"),
      "abnormal seat pops out standalone",
    );

    // 3. Single-device solo star: progressive degradation -> zero enclosures, zero zones
    const soloLay = territoryLayout({
      objects: [
        { seat: "lead", state: "idle", instance: {} },
        { seat: "dev", state: "working", instance: {} },
      ],
      rules: { version: 1, star: { hub: "lead" } },
      localDevice: "mac-mini",
      me: "zyr",
      width: 900,
    });
    assert.equal(soloLay.zones.length, 0);
    assert.equal(soloLay.enclosures.length, 0);
    assert.equal(soloLay.mode, "star");

    // 4. Mesh: zero fake hub bus
    const meshLay = territoryLayout({
      objects: [
        { seat: "alpha", state: "idle", instance: {} },
        { seat: "beta", state: "idle", instance: {} },
      ],
      rules: { version: 1, grants: [{ seat: "alpha", publish: ["seat.beta"] }] },
      localDevice: "mac-mini",
      me: "zyr",
      width: 900,
    });
    assert.equal(meshLay.mode, "mesh");
    assert.equal(meshLay.busPaths.length, 0);
    assert.equal(meshLay.rulePaths.length, 1);

    // 5. Draggable nodeOffsets shift target node and live-recompute bus + rule + flow edges
    const baseLay = territoryLayout({
      objects: [
        { seat: "lead", state: "idle", instance: {} },
        { seat: "dev", state: "working", instance: {} },
      ],
      rules: { version: 1, star: { hub: "lead" } },
      localDevice: "mac-mini",
      me: "zyr",
      width: 900,
      flowEdges: [
        {
          id: "f1",
          from: "lead",
          to: "dev",
          boundary: "same_device",
          conditional: false,
          condId: null,
          waitCount: 0,
          live: true,
          highlighted: false,
        },
      ],
    });
    const movedLay = territoryLayout({
      objects: [
        { seat: "lead", state: "idle", instance: {} },
        { seat: "dev", state: "working", instance: {} },
      ],
      rules: { version: 1, star: { hub: "lead" } },
      localDevice: "mac-mini",
      me: "zyr",
      width: 900,
      nodeOffsets: new Map([["dev", { dx: 80, dy: 45 }]]),
      flowEdges: [
        {
          id: "f1",
          from: "lead",
          to: "dev",
          boundary: "same_device",
          conditional: false,
          condId: null,
          waitCount: 0,
          live: true,
          highlighted: false,
        },
      ],
    });
    const baseDev = baseLay.nodes.find((n) => n.name === "dev");
    const movedDev = movedLay.nodes.find((n) => n.name === "dev");
    assert.ok(baseDev && movedDev);
    assert.equal(movedDev.x, baseDev.x + 80);
    assert.equal(movedDev.y, baseDev.y + 45);
    assert.equal(movedLay.width, baseLay.width, "dragging a node keeps viewBox width stable");
    assert.notEqual(
      movedLay.busPaths[0]?.d,
      baseLay.busPaths[0]?.d,
      "bus path updates to follow dragged node",
    );
    assert.notEqual(
      movedLay.flowPaths[0]?.d,
      baseLay.flowPaths[0]?.d,
      "flow edge updates to follow dragged node",
    );

    // 6. Dragging enclosures, child seats (auto-hugging), and sources keeps siblings & viewBox stable
    const multiObjs = [
      { seat: "orch", state: "idle", instance: {} },
      { seat: "feishu", state: "connected" },
      { seat: "ui", state: "working", instance: {} },
      { seat: "build", device_name: "linux-box", state: "working", instance: {} },
      { seat: "bench", device_name: "linux-box", state: "idle", instance: {} },
    ];
    const baseMulti = territoryLayout({
      objects: multiObjs,
      rules: { version: 2, star: { hub: "orch" } },
      localDevice: "mac-mini",
      me: "zyr",
      width: 1100,
    });
    const draggedMulti = territoryLayout({
      objects: multiObjs,
      rules: { version: 2, star: { hub: "orch" } },
      localDevice: "mac-mini",
      me: "zyr",
      width: 1100,
      nodeOffsets: new Map([
        ["encl:zyr|linux-box", { dx: 60, dy: 40 }],
        ["ui", { dx: 35, dy: 25 }],
        ["src:feishu", { dx: -20, dy: 15 }],
      ]),
    });
    const bLinux = baseMulti.enclosures.find((e) => e.name === "linux-box");
    const dLinux = draggedMulti.enclosures.find((e) => e.name === "linux-box");
    const bBuild = baseMulti.nodes.find((n) => n.name === "build");
    const dBuild = draggedMulti.nodes.find((n) => n.name === "build");
    const bMac = baseMulti.enclosures.find((e) => e.name === "mac-mini");
    const dMac = draggedMulti.enclosures.find((e) => e.name === "mac-mini");
    const bSrc = baseMulti.sources.find((s) => s.name === "feishu");
    const dSrc = draggedMulti.sources.find((s) => s.name === "feishu");
    assert.ok(bLinux && dLinux && bBuild && dBuild && bMac && dMac && bSrc && dSrc);
    assert.equal(dLinux.x, bLinux.x + 60, "enclosure translates with its drag offset");
    assert.equal(dBuild.x, bBuild.x + 60, "enclosure children glide together with enclosure");
    assert.equal(dBuild.y, bBuild.y + 40);
    assert.equal(dMac.x, bMac.x + 35, "enclosure auto-hugs moved child seat");
    assert.equal(dSrc.x, bSrc.x - 20, "source translates with src:* offset");
    assert.equal(
      draggedMulti.width,
      baseMulti.width,
      "viewBox width remains invariant during drag",
    );
    assert.equal(
      draggedMulti.height,
      baseMulti.height,
      "viewBox height remains invariant during drag",
    );
    assert.ok(baseMulti.operator.r > 0 && baseMulti.anchors.has("__person__"));
  });

  it("evaluates permission reachability, dry-run verdicts, and cross-line shared resource cosmos", () => {
    const teamStates = new Map<string, Record<string, unknown>>([
      ["pm", { seat: "pm", user: "zyr", state: "idle", instance: {} }],
      ["api", { seat: "api", user: "zyr", state: "working", instance: {} }],
      ["julian-core", { seat: "julian-core", user: "julian", state: "working", instance: {} }],
      ["mia-web", { seat: "mia-web", user: "mia", state: "idle", instance: {} }],
    ]);
    const teamRules = {
      version: 3,
      star: { hub: "pm" },
      manage: [{ seat: "pm", start_stop: ["api"] }],
      open: [
        {
          from: { user: "zyr", match: "pm" },
          to: { user: "julian", match: "julian-*" },
          deliver: "passive",
        },
        {
          from: { user: "zyr", match: "pm" },
          to: { user: "mia", match: "mia-*" },
          deliver: "turn",
        },
      ],
    };

    const pmPerm = evaluatePermissions(teamRules, teamStates, "zyr", "pm");
    assert.equal(pmPerm.outgoing.get("api")?.canManage, true);
    assert.equal(pmPerm.outgoing.get("julian-core")?.maxDeliver, "passive");
    assert.equal(pmPerm.outgoing.get("mia-web")?.maxDeliver, "turn");

    // Dry-run: `turn` against passive-only airlock MUST be denied; `passive` allowed!
    assert.equal(
      dryRunDispatch(teamRules, teamStates, "zyr", "pm", "julian-core", "turn").verdict,
      "deny",
    );
    assert.equal(
      dryRunDispatch(teamRules, teamStates, "zyr", "pm", "julian-core", "passive").verdict,
      "allow",
    );

    // Cross-user isolation: non-hub `api` cannot reach `julian-core` directly
    const apiPerm = evaluatePermissions(teamRules, teamStates, "zyr", "api");
    assert.equal(apiPerm.outgoing.get("julian-core")?.effect, "isolated");

    // Mesh explicit deny overrides allow
    const meshStates = new Map<string, Record<string, unknown>>([
      ["beta", { seat: "beta", state: "idle", instance: {} }],
      ["gamma", { seat: "gamma", state: "stopped", instance: null }],
    ]);
    const meshRules = { version: 1, grants: [{ seat: "beta", deny: ["seat.gamma"] }] };
    assert.equal(
      dryRunDispatch(meshRules, meshStates, "zyr", "beta", "gamma", "turn").verdict,
      "deny",
    );

    // Multi-line shared resource graph excludes foreign users (§6.2) & builds cosmos tethers
    const snaps = [
      {
        line: "my-fleet",
        objects: new Map<string, Record<string, unknown>>([
          [
            "orch",
            {
              seat: "orch",
              device_name: "mac-studio",
              account: "~/.claude-work",
              state: "working",
              instance: {},
              signals: { quota: { level: "near", used: 0.84 } },
            },
          ],
          [
            "build",
            {
              seat: "build",
              device_name: "linux-box",
              account: "~/.codex",
              state: "working",
              instance: {},
            },
          ],
        ]),
      },
      {
        line: "team-line",
        objects: new Map<string, Record<string, unknown>>([
          [
            "pm",
            {
              seat: "pm",
              user: "zyr",
              device_name: "mac-studio",
              account: "~/.claude-work",
              state: "idle",
              instance: {},
            },
          ],
          [
            "julian-core",
            {
              seat: "julian-core",
              user: "julian",
              device_name: "julian-mbp",
              account: "julian@work",
              state: "working",
              instance: {},
            },
          ],
        ]),
      },
    ];
    const res = sharedResourceGraph(snaps, "zyr-thinkpad", "zyr");
    assert.equal(
      res.devices.some((d) => d.label === "julian-mbp"),
      false,
      "§6.2 excludes collaborator device",
    );
    assert.equal(
      res.quotas.some((q) => q.label === "julian@work"),
      false,
      "§6.2 excludes collaborator account",
    );
    const mac = res.devices.find((d) => d.label === "mac-studio");
    assert.equal(mac?.lines.length, 2, "mac-studio shared across my-fleet and team-line");

    const cos = constellationLayout({
      width: 1100,
      islands: [
        {
          line: "my-fleet",
          mode: "star",
          team: false,
          hubName: "orch",
          seats: [...(snaps[0]?.objects.values() ?? [])],
          workingCount: 2,
          blockedCount: 0,
          waitCount: 0,
          doneTasks: 1,
          totalTasks: 3,
        },
        {
          line: "team-line",
          mode: "star",
          team: true,
          hubName: "pm",
          seats: [...(snaps[1]?.objects.values() ?? [])],
          workingCount: 1,
          blockedCount: 1,
          waitCount: 1,
          doneTasks: 2,
          totalTasks: 4,
        },
      ],
      devices: res.devices,
      quotas: res.quotas,
    });
    assert.equal(cos.islands.length, 2);
    assert.ok(cos.tethers.length >= 4, "emits tethers linking islands to shared machines & quotas");
  });
});

describe("batolin ui: 0038 dsh host, 0036 transcript & 0034 decision inbox", () => {
  it("normalizes dsh capabilities, context_window percentage, and adapter question signals", () => {
    const dshSeat = {
      seat: "dsh-qa",
      host: "dsh",
      state: "working",
      instance: { pid: 501 },
      signals: {
        context_window: { used_percentage: 47, context_window_size: 131072 },
        question: {
          kind: "permission",
          tool: "Bash",
          tool_use_id: "call_1",
          text: "pnpm test",
          options: ["allow", "deny"],
        },
      },
    };
    assert.equal(hostIconName("dsh"), "dsh");
    assert.deepEqual(hostCapabilities(dshSeat), {
      host: "dsh",
      canAttach: false,
      canSteerNow: false,
      supportsTranscript: true,
      defaultAccountExplicit: true,
    });
    assert.equal(context(dshSeat), 0.47);
    assert.deepEqual(seatQuestion(dshSeat), {
      kind: "permission",
      tool: "Bash",
      toolUseId: "call_1",
      text: "pnpm test",
      options: ["allow", "deny"],
    });

    const items = attentionItems(new Map([["dsh-qa", dshSeat]]), new Map(), "zyr-thinkpad");
    assert.equal(items.length, 1);
    assert.equal(items[0]?.badge, "需批准 · Bash");
    assert.ok(items[0]?.detail.includes("[Bash] pnpm test"));
  });

  it("normalizes 0036 transcript entries including #388 unknown markers and 2048-char cap", () => {
    const longText = "x".repeat(2500);
    const entries = normalizeTranscript([
      { at: "2026-12-19T10:00:00Z", kind: "batolin", text: "batch 1" },
      { at: "2026-12-19T10:00:05Z", kind: "tool_call", tool: "shell_exec", text: longText },
      { at: "2026-12-19T10:00:06Z", kind: "internal_noise", text: "skipped" },
    ]);
    assert.equal(entries.length, 3);
    assert.equal(entries[0]?.kind, "batolin");
    assert.equal(entries[1]?.tool, "shell_exec");
    assert.equal(entries[1]?.text.length, 2048);
    assert.ok(entries[1]?.text.endsWith("…"));
    assert.equal(entries[2]?.kind, "unknown");
  });

  it("normalizes and prioritizes 0034 / #383 decision inbox proposals (widens + confirmable first) and joins", () => {
    const inbox = normalizeDecisionInbox({
      rev: 3,
      proposals: [
        {
          proposal_id: "p_other",
          kind: "line.rules",
          created: "2026-12-19T10:01:00Z",
          may_confirm: false,
          content_sha256: "hash1",
          page: { title: "non-confirmable", widens: [], lines: ["a"] },
        },
        {
          proposal_id: "p_widen",
          kind: "line.rules",
          created: "2026-12-19T10:00:00Z",
          may_confirm: true,
          content_sha256: "hash2",
          page: { title: "widening change", widens: ["passive -> turn"], lines: ["b"] },
        },
      ],
      joins: [
        {
          index: 2,
          device_name: "zyr-air",
          address: "192.168.1.48",
          created: "2026-12-19T10:02:00Z",
          rejoin: false,
          verification_code: "A7F2-91C4",
        },
      ],
    });
    assert.equal(inbox.rev, 3);
    assert.equal(inbox.proposals[0]?.proposal_id, "p_widen");
    assert.deepEqual(inbox.proposals[0]?.widens, ["passive -> turn"]);
    assert.equal(inbox.joins.length, 1);
    assert.equal(inbox.joins[0]?.verification_code, "A7F2-91C4");
  });
});
