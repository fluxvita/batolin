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
  analyzeDecisionOption,
  constellationLayout,
  context,
  contextHealth,
  hostCapabilities,
  isSeatUnreadCompletion,
  layout,
  matchIdeActivityForDecision,
  normalizePriority,
  normalizeTranscript,
  seatCompletion,
  seatGroup,
  seatIdeReply,
  seatQuestion,
  seatTitle,
  territoryLayout,
  topology,
} from "../src/ui/page/graph.js";
import { hostIconName } from "../src/ui/page/icons.js";
import {
  activeSnoozeEntries,
  buildHandoverHubSyncPrompt,
  buildHandoverPrompt,
  collectReviewItems,
  extractSeatChecks,
  formatHistoryTime,
  isSnoozed,
  planSeatHandover,
  recordDecisionHistory,
  snoozeKey,
} from "../src/ui/page/notify.js";
import {
  accountQuotaPools,
  activeFlowEdges,
  attentionItems,
  buildDieTiles,
  buildFleetModel,
  buildPeerSyncNotice,
  buildSquadPointerPrompt,
  buildThreads,
  campaigns,
  classifyWebAlertState,
  computeUrgencyLayoutOffsets,
  conditionalTasks,
  DIE_PIP_SLOTS,
  deriveDecisionPriority,
  descendants,
  deviceCoverage,
  dispatchGuard,
  dryRunDispatch,
  effectiveKind,
  evaluatePermissions,
  extractSeatArtifacts,
  extractSeatContextAnchor,
  extractSeatEphemeral,
  extractSeatSignalsMeta,
  extractSyncSummary,
  extractWorktreeStatus,
  filterThreads,
  findMatchingWildcard,
  fleetTier,
  isStaleQuiet,
  isThreadRelevantToMe,
  isValidSeatName,
  makeContextBoundaryTag,
  nextPriority,
  nextWildcardSeatName,
  normalizeDecisionInbox,
  normalizeLinkRules,
  normalizeSquadContext,
  normalizeWildcardPools,
  openGates,
  overdueAttentionItems,
  parseInlineTarget,
  parseLinks,
  parseRescuePeerMentions,
  participantsExcludingHub,
  priorityRank,
  recipient,
  relations,
  rootOf,
  STALE_QUIET_MIN,
  seatAttentionKey,
  sharedResourceGraph,
  shouldNudgeInQuietMode,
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
    assert.equal(soloLay.attentionLane, null, "small healthy line renders zero attention lane");
    assert.equal(soloLay.attentionGhosts.length, 0);

    // 3b. Scheme 1 Attention Lane: elevates blocked & >=85% critical seats while preserving fixed ghost slots!
    const sixObjs = [
      { seat: "router", state: "working", instance: {} },
      { seat: "a-healthy", state: "idle", instance: {} },
      { seat: "b-healthy", state: "working", instance: {} },
      { seat: "c-healthy", state: "idle", instance: {} },
      { seat: "d-healthy", state: "idle", instance: {} },
      {
        seat: "e-crit",
        session_name: "高载席",
        state: "working",
        instance: {},
        signals: { context_window: { used_percentage: 95 } },
      },
      {
        seat: "f-p1",
        session_name: "待决席",
        state: "blocked",
        instance: {},
        signals: { question: { priority: "P1", text: "请拍板" } },
      },
    ];
    const attnLay = territoryLayout({
      objects: sixObjs,
      rules: { version: 2, star: { hub: "router" } },
      localDevice: "mac-mini",
      me: "zyr",
      width: 1100,
    });
    assert.ok(attnLay.attentionLane !== null, "produces top swimlane metadata when alerts exist");
    assert.deepEqual(attnLay.attentionLane.seats, ["f-p1", "e-crit"]);
    assert.equal(attnLay.attentionLane.items.length, 2);
    assert.equal(attnLay.attentionLane.items[0]?.priority, "P1");
    assert.equal(attnLay.attentionLane.items[1]?.pct, 95);
    assert.equal(
      attnLay.attentionGhosts.length,
      2,
      "reserves exact ghost slots for elevated seats",
    );
    const fNode = attnLay.nodes.find((n) => n.name === "f-p1");
    const aNode = attnLay.nodes.find((n) => n.name === "a-healthy");
    const fGhost = attnLay.attentionGhosts.find((g) => g.seat === "f-p1");
    assert.ok(fNode !== undefined && aNode !== undefined && fGhost !== undefined);
    assert.equal(fNode.elevated, true);
    assert.equal(fNode.y, fGhost.y, "fixed spatial grid coordinates never shift");
    assert.ok(fGhost.y > aNode.y, "ghost footprint preserves exact home slot in row 2");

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
      title: null,
      text: "pnpm test",
      detail: null,
      priority: null,
      ref: null,
      url: null,
      options: ["allow", "deny"],
      optionItems: [
        { id: "opt_0", label: "allow", desc: "", recommended: false },
        { id: "opt_1", label: "deny", desc: "", recommended: false },
      ],
    });

    const items = attentionItems(new Map([["dsh-qa", dshSeat]]), new Map(), "zyr-thinkpad");
    assert.equal(items.length, 1);
    assert.equal(items[0]?.badge, "需批准 · Bash");
    assert.ok(items[0]?.detail.includes("[Bash] pnpm test"));
  });

  it("normalizes 0036 transcript entries including #388 unknown markers and role-aware length caps", () => {
    const longTool = "x".repeat(2500);
    const longReply = "y".repeat(3200);
    const entries = normalizeTranscript([
      { at: "2026-12-19T10:00:00Z", kind: "batolin", text: "batch 1" },
      { at: "2026-12-19T10:00:05Z", kind: "tool_call", tool: "shell_exec", text: longTool },
      { at: "2026-12-19T10:00:06Z", kind: "assistant", text: longReply },
      { at: "2026-12-19T10:00:07Z", kind: "internal_noise", text: "skipped" },
    ]);
    assert.equal(entries.length, 4);
    assert.equal(entries[0]?.kind, "batolin");
    assert.equal(entries[1]?.tool, "shell_exec");
    assert.equal(entries[1]?.text.length, 2048);
    assert.ok(entries[1]?.text.endsWith("…"));
    assert.equal(entries[2]?.kind, "assistant");
    assert.equal(entries[2]?.text.length, 3200);
    assert.equal(entries[3]?.kind, "unknown");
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

describe("batolin ui: priority P0/P1/P2, context health, multi-option decisions & quiet mode", () => {
  it("grades context_window into 3 honest health tiers and returns null when unreported", () => {
    assert.equal(contextHealth({ seat: "a", instance: {} }), null);
    assert.deepEqual(contextHealth({ signals: { context_window: { used_percentage: 47 } } }), {
      pct: 47,
      ratio: 0.47,
      tier: "healthy",
      label: "充裕",
    });
    assert.deepEqual(contextHealth({ signals: { context: { used: 0.71 } } }), {
      pct: 71,
      ratio: 0.71,
      tier: "warm",
      label: "拥挤",
    });
    assert.deepEqual(contextHealth({ signals: { context: { used: 0.86 } } }), {
      pct: 86,
      ratio: 0.86,
      tier: "critical",
      label: "过载",
    });
  });

  it("normalizes high-context multi-option approval payloads directly onto 0038 signals.question", () => {
    const migratedSeat = {
      seat: "ui-ux",
      host: "antigravity",
      state: "blocked",
      instance: { pid: 901 },
      signals: {
        context: { used: 0.84 },
        question: {
          kind: "question",
          priority: "P2",
          ref: "acme/web!100",
          url: "https://gitlab.example.com/acme/web/-/merge_requests/100",
          title: "[P2 再次冲突] web!100：440 个 public/ 产物冲突",
          detail:
            "零源码冲突，全部 440 处均为生成的 public/ 静态页；rebase 重建时需跑通 home-performance。",
          options: [
            {
              id: "dispatch_ui_rebase_and_assign_reviewer",
              label: "派「UI · 控制台」rebase 并指派 @reviewer（推荐）",
              desc: "零源码冲突，重跑构建后强推并提审。",
              recommended: true,
            },
            {
              id: "dispatch_ui_rebase_only",
              label: "仅 rebase + 重构建推送",
              desc: "暂不指派 Reviewer。",
            },
          ],
        },
      },
    };
    const sq = seatQuestion(migratedSeat);
    assert.ok(sq !== null);
    assert.equal(sq.priority, "P2");
    assert.equal(sq.ref, "acme/web!100");
    assert.equal(sq.optionItems.length, 2);
    assert.equal(sq.optionItems[0]?.recommended, true);
    assert.equal(sq.optionItems[0]?.id, "dispatch_ui_rebase_and_assign_reviewer");

    const failedSeat = { seat: "build", state: "failed", instance: { pid: 902 } };
    const items = attentionItems(
      new Map([
        ["ui-ux", migratedSeat],
        ["build", failedSeat],
      ]),
      new Map(),
      "zyr-thinkpad",
    );
    assert.equal(items.length, 2);
    assert.equal(items[0]?.seat, "build", "P0 failed seat sorts ahead of P2 multi-option decision");
    assert.equal(items[0]?.priority, "P0");
    assert.equal(items[1]?.seat, "ui-ux");
    assert.equal(items[1]?.priority, "P2");
    assert.equal(items[1]?.actionType, "decide");
  });

  it("derives explicit/hard-signal priorities, supports session overrides, and gates quiet mode", () => {
    assert.equal(normalizePriority("[P0] emergency stop"), "P0");
    assert.equal(normalizePriority("ordinary sentence"), null);
    assert.equal(deriveDecisionPriority({ kind: "proposal", widensCount: 2 }), "P0");
    assert.equal(deriveDecisionPriority({ kind: "join" }), "P2");
    assert.equal(deriveDecisionPriority({ kind: "join" }, "P0"), "P0");
    assert.equal(nextPriority("P0"), "P1");
    assert.equal(nextPriority("P1"), "P2");
    assert.equal(nextPriority("P2"), "P0");
    assert.ok(priorityRank("P0") < priorityRank("P1") && priorityRank("P1") < priorityRank("P2"));
    assert.equal(shouldNudgeInQuietMode("P0", true), true);
    assert.equal(shouldNudgeInQuietMode("P1", true), false);
    assert.equal(shouldNudgeInQuietMode("P2", true), false);
    assert.equal(shouldNudgeInQuietMode("P2", false), true);
  });
});

describe("batolin ui: 0031 wildcard agent creation & auto-spawn on unspecified target", () => {
  const sampleLocal = {
    device_name: "zyr-thinkpad",
    wildcard_seats: [
      {
        line: "my-fleet",
        prefix: "agent-",
        kind: "claude-code",
        cwd: "~/workspace",
        permission_mode: null,
        max_running: 4,
        max_names: 8,
        running: 1,
        names: ["agent-1"],
        hold: "local",
        hold_problem: null,
      },
      {
        line: "my-fleet",
        prefix: "refused-",
        kind: "dsh",
        cwd: "~/workspace",
        permission_mode: null,
        max_running: 2,
        max_names: 4,
        running: 0,
        names: [],
        hold: "refused",
        hold_problem: "name_taken",
      },
      {
        line: "other-line",
        prefix: "other-",
        kind: "codex",
        cwd: "~/other",
        permission_mode: null,
        max_running: 2,
        max_names: 4,
        running: 0,
        names: [],
        hold: "local",
        hold_problem: null,
      },
    ],
    remote_wildcard_seats: [
      { line: "my-fleet", prefix: "gpu-", device_name: "linux-box", kind: "dsh" },
    ],
  };

  it("normalizes local + remote 0031 wildcard pools and generates collision-free seat names", () => {
    const pools = normalizeWildcardPools(sampleLocal, "my-fleet");
    assert.equal(pools.length, 3);
    assert.equal(pools[0]?.prefix, "agent-");
    assert.equal(pools[0]?.remote, false);
    assert.equal(pools[2]?.prefix, "gpu-");
    assert.equal(pools[2]?.remote, true);

    assert.ok(pools[0] !== undefined && pools[1] !== undefined);
    assert.equal(nextWildcardSeatName(pools[0], ["orch", "agent-1"]), "agent-2");
    assert.equal(nextWildcardSeatName(pools[1], ["orch"]), null, "refused pool cannot spawn");
    assert.equal(isValidSeatName("agent-2"), true);
    assert.equal(isValidSeatName("system"), false);
    assert.equal(isValidSeatName("Bad Space"), false);
  });

  it("parses unspecified prompts, existing @seats, and named wildcard @prefix-name spawns", () => {
    const pools = normalizeWildcardPools(sampleLocal, "my-fleet");
    const existing = new Set(["orch", "dsh-qa", "agent-1"]);

    const unspec = parseInlineTarget("帮我排查 Safari 白屏问题", existing, pools);
    assert.equal(unspec.mode, "unspecified");
    assert.equal(unspec.seat, null);
    assert.equal(unspec.body, "帮我排查 Safari 白屏问题");

    const hit = parseInlineTarget("@dsh-qa 跑一下单测", existing, pools);
    assert.equal(hit.mode, "existing");
    assert.equal(hit.seat, "dsh-qa");
    assert.equal(hit.body, "跑一下单测");

    const namedSpawn = parseInlineTarget("@agent-auth 修一下登录态", existing, pools);
    assert.equal(namedSpawn.mode, "spawn_named");
    assert.equal(namedSpawn.seat, "agent-auth");
    assert.equal(namedSpawn.body, "修一下登录态");

    const matched = findMatchingWildcard(pools, "gpu-train1");
    assert.ok(matched !== null && matched.pool.remote === true && matched.full === false);

    const bad = parseInlineTarget("@ghost-1 你好", existing, pools);
    assert.equal(bad.mode, "unknown_target");
  });
});

describe("batolin ui: worktree telemetry, collab archive search & urgency smart sort", () => {
  it("extracts git worktree branch and dirty count cleanly", () => {
    assert.equal(extractWorktreeStatus(undefined), null);
    assert.equal(extractWorktreeStatus({ seat: "a", signals: {} }), null);
    const clean = extractWorktreeStatus({
      seat: "ui-ux",
      signals: { worktree: { branch: "main", dirty_count: 0, path: "/tmp/repo" } },
    });
    assert.deepEqual(clean, { branch: "main", dirtyCount: 0, dirty: false, path: "/tmp/repo" });
    const dirty = extractWorktreeStatus({
      seat: "artifact",
      signals: { worktree: { branch: "feat/renderer", dirty_count: 4 } },
    });
    assert.deepEqual(dirty, { branch: "feat/renderer", dirtyCount: 4, dirty: true, path: null });
  });

  it("filters collab threads by multi-token keyword and status across parent + child messages", () => {
    const states = new Map<string, Record<string, unknown>>([
      ["router", { seat: "router", state: "idle", instance: {} }],
      ["ui-ux", { seat: "ui-ux", state: "idle", instance: {} }],
      ["qa", { seat: "qa", state: "idle", instance: {} }],
    ]);
    const msgs = [
      {
        id: "m1",
        ts: "2026-12-19T10:00:00.000Z",
        subject: "seat.router",
        from: { kind: "source", name: "gitlab" },
        origin: "external",
        reply_to: null,
        refs: [],
        body: "[acme/web!100] 首页性能回归修复",
      },
      {
        id: "m2",
        ts: "2026-12-19T10:01:00.000Z",
        subject: "seat.ui-ux",
        from: { kind: "seat", name: "router" },
        origin: "session",
        reply_to: null,
        refs: ["m1"],
        body: "请 rebase web!100 并重跑构建",
      },
      {
        id: "m3",
        ts: "2026-12-19T10:05:00.000Z",
        subject: "seat.router",
        from: { kind: "seat", name: "qa" },
        origin: "session",
        kind: "done",
        reply_to: null,
        refs: [],
        body: "Console v0.1.1-rc.123 回归验证通过",
      },
    ];
    const threads = buildThreads(msgs, states);
    const roots = [...threads.values()].filter((th) => th.parent === null);

    const byMr = filterThreads(roots, "!100 ui-ux", "all", threads);
    assert.equal(byMr.length, 1);
    assert.equal(byMr[0]?.id, "m1");

    const doneOnly = filterThreads(roots, "", "done", threads);
    assert.equal(doneOnly.length, 1);
    assert.equal(doneOnly[0]?.id, "m3");

    const none = filterThreads(roots, "nonexistent-token", "all", threads);
    assert.equal(none.length, 0);
  });

  it("permutes non-hub seats by urgency into existing spatial slots without overlaps", () => {
    const nodes = [
      { name: "router", x: 100, y: 200, w: 160, h: 52, obj: { seat: "router", state: "idle" } },
      {
        name: "idle-a",
        x: 320,
        y: 80,
        w: 160,
        h: 52,
        obj: { seat: "idle-a", state: "idle", signals: { context: { used: 0.2 } } },
      },
      {
        name: "heavy-b",
        x: 320,
        y: 180,
        w: 160,
        h: 52,
        obj: { seat: "heavy-b", state: "idle", signals: { context: { used: 0.9 } } },
      },
      {
        name: "blocked-c",
        x: 320,
        y: 280,
        w: 160,
        h: 52,
        obj: { seat: "blocked-c", state: "blocked", signals: { context: { used: 0.5 } } },
      },
    ];
    const offsets = computeUrgencyLayoutOffsets(nodes, "router");
    assert.equal(offsets.has("router"), false, "hub stays anchored");
    assert.deepEqual(
      offsets.get("blocked-c"),
      { dx: 0, dy: -200 },
      "blocked seat promoted to top slot",
    );
    assert.deepEqual(offsets.get("idle-a"), { dx: 0, dy: 200 }, "idle seat moved to bottom slot");
  });

  it("extracts seat L3 artifact capsules and rejects non-loopback URLs", () => {
    assert.equal(extractSeatArtifacts(undefined), null);
    const parsed = extractSeatArtifacts({
      seat: "promo-video",
      signals: {
        artifacts: {
          total: 2,
          images: 1,
          videos: 1,
          htmls: 0,
          gallery_url: "http://127.0.0.1:4701/preview?seat=promo-video",
          items: [
            {
              id: "art_1",
              kind: "video",
              name: "promo.mp4",
              previewUrl: "http://127.0.0.1:4701/preview?seat=promo-video&id=art_1",
              rawUrl: "http://127.0.0.1:4701/artifact/art_1",
            },
            {
              id: "art_2",
              kind: "image",
              name: "shot.png",
              previewUrl: "http://127.0.0.1:4701/preview?seat=promo-video&id=art_2",
              rawUrl: "https://evil.example.com/leak.png",
            },
            {
              id: "art_evil",
              kind: "html",
              name: "evil.html",
              previewUrl: "https://evil.example.com/phish.html",
              rawUrl: "https://evil.example.com/phish.html",
            },
          ],
        },
      },
    });
    assert.ok(parsed !== null);
    assert.equal(parsed.videos, 1);
    assert.equal(parsed.items.length, 2, "external non-loopback artifact previewUrl rejected");
    assert.equal(parsed.items[0]?.id, "art_1");
    assert.equal(parsed.items[0]?.rawUrl, "http://127.0.0.1:4701/artifact/art_1");
    assert.equal(parsed.items[1]?.rawUrl, "", "non-loopback rawUrl stripped cleanly");
  });

  it("produces identical seatAttentionKey across Seat Drawer, Collab, and attentionItems", () => {
    const uiObj = {
      seat: "ui-ux",
      state: "blocked",
      instance: { pid: 1 },
      waiting_for: "[P2 再次冲突] web!100",
      attention: { kind: "question", since: "2026-12-19T14:39:00.000Z" },
      signals: {
        question: {
          kind: "question",
          priority: "P2",
          title: "[P2 再次冲突] web!100",
          text: "[P2 再次冲突] web!100",
          options: [{ id: "opt1", label: "Rebase", recommended: true }],
        },
      },
    };
    const items = attentionItems(new Map([["ui-ux", uiObj]]), new Map(), "mac-mini");
    assert.equal(items.length, 1);
    assert.equal(seatAttentionKey("ui-ux", uiObj), items[0]?.key);
    assert.equal(items[0]?.key, "seat:ui-ux:question:2026-12-19T14:39:00.000Z");
  });

  it("classifies Web App alert states and evaluates SLA overdue reminders", () => {
    const emptyGov = { proposals: [], joins: [] };
    assert.equal(classifyWebAlertState([], emptyGov, 0, 0).favicon, "icon.svg");
    assert.equal(classifyWebAlertState([], emptyGov, 0, 2).favicon, "icon-working.svg");

    const p1Item = {
      key: "seat:ui-ux:question:1",
      kind: "question" as const,
      priority: "P1" as const,
      badge: "等你回答",
      title: "ui-ux",
      detail: "440 处冲突",
      where: "mac",
      actionLabel: "决策",
      actionType: "decide" as const,
    };
    const p0Item = {
      ...p1Item,
      key: "seat:db:failed:1",
      kind: "failed" as const,
      priority: "P0" as const,
    };
    const qState = classifyWebAlertState([p1Item], emptyGov, 0, 1);
    assert.equal(qState.tone, "question");
    assert.equal(qState.favicon, "icon-question.svg");
    assert.ok(qState.title.includes("❓"));

    const aState = classifyWebAlertState([p1Item, p0Item], emptyGov, 0, 1);
    assert.equal(aState.tone, "alert");
    assert.equal(aState.favicon, "icon-alert.svg");
    assert.ok(aState.title.includes("🔴"));

    const t0 = 1_000_000;
    const seenAt = new Map([
      [p1Item.key, t0],
      [p0Item.key, t0],
    ]);
    const remCounts = new Map<string, number>();
    const due16 = overdueAttentionItems([p1Item, p0Item], seenAt, remCounts, t0 + 16 * 60_000, {
      quietMode: false,
    });
    assert.deepEqual(
      due16.map((x) => x.key),
      [p0Item.key],
    );
    const due35Quiet = overdueAttentionItems(
      [p1Item, p0Item],
      seenAt,
      remCounts,
      t0 + 35 * 60_000,
      {
        quietMode: true,
      },
    );
    assert.deepEqual(
      due35Quiet.map((x) => x.key),
      [p0Item.key],
    );
    remCounts.set(p0Item.key, 3);
    const dueCapped = overdueAttentionItems([p0Item], seenAt, remCounts, t0 + 60 * 60_000, {
      quietMode: false,
    });
    assert.equal(dueCapped.length, 0);
  });

  it("manages snooze expiry, audit history ring buffer, review inbox & handover packets", () => {
    const snoozes = new Map<string, number>();
    const t0 = 5_000_000;
    snoozeKey(snoozes, "k1", 15 * 60_000, t0);
    assert.equal(isSnoozed(snoozes, "k1", t0 + 5 * 60_000), true);
    assert.equal(activeSnoozeEntries(snoozes, t0 + 5 * 60_000).length, 1);
    assert.equal(activeSnoozeEntries(snoozes, t0 + 5 * 60_000)[0]?.remainingMin, 10);
    assert.equal(isSnoozed(snoozes, "k1", t0 + 16 * 60_000), false);
    assert.equal(snoozes.size, 0, "expired snooze entry is pruned automatically");

    const hist: import("../src/ui/page/notify.js").DecisionHistoryEntry[] = [];
    for (let i = 0; i < 65; i++) {
      recordDecisionHistory(hist, {
        kind: "decide",
        line: "my-fleet",
        seat: `s-${i}`,
        summary: `opt ${i}`,
        ts: t0 + i * 1000,
      });
    }
    assert.equal(hist.length, 60, "history capped at 60 entries");
    assert.equal(hist[0]?.seat, "s-64", "newest entry first");
    assert.match(formatHistoryTime(t0), /^\d{2}:\d{2}:\d{2}$/);

    const objs = new Map<string, Record<string, unknown>>([
      [
        "bench",
        {
          seat: "bench",
          state: "idle",
          instance: {},
          signals: {
            worktree: { branch: "perf/wait", dirty_count: 0 },
            checks: { label: "24/24 pass", ok: true },
          },
        },
      ],
    ]);
    assert.deepEqual(extractSeatChecks(objs.get("bench")), { label: "24/24 pass", ok: true });
    const doneThreads = buildThreads(
      [
        {
          id: "m1",
          ts: "2026-12-20T01:00:00.000Z",
          subject: "seat.bench",
          from: { kind: "seat", name: "orch" },
          origin: "session",
          reply_to: null,
          refs: [],
          body: "跑基准测试",
        },
        {
          id: "m2",
          ts: "2026-12-20T01:05:00.000Z",
          subject: "seat.orch",
          from: { kind: "seat", name: "bench" },
          origin: "session",
          kind: "done",
          reply_to: "m1",
          refs: [],
          body: "p50 降到 28ms，全部通过",
        },
      ],
      objs,
    );
    const reviews = collectReviewItems(
      [{ line: "my-fleet", objects: objs, threads: doneThreads }],
      new Set(),
    );
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0]?.seat, "bench");
    assert.equal(reviews[0]?.checks?.label, "24/24 pass");
    assert.equal(reviews[0]?.worktree?.branch, "perf/wait");

    const afterAccept = collectReviewItems(
      [{ line: "my-fleet", objects: objs, threads: doneThreads }],
      new Set(["my-fleet|m1"]),
    );
    assert.equal(afterAccept.length, 0);

    const prompt = buildHandoverPrompt(
      "build",
      {
        seat: "build",
        signals: { worktree: { branch: "release/0.2.0", dirty_count: 3 } },
      },
      [],
      83,
    );
    assert.ok(prompt.includes("@build"));
    assert.ok(prompt.includes("83%"));
    assert.ok(prompt.includes("release/0.2.0"));
    assert.ok(prompt.includes("3 处未提交改动"));
  });

  it("supports Phase 1 declarative link rules and safe signals.badges / signals.links", () => {
    const rules = normalizeLinkRules([
      { host: "https://git.acme.internal/", provider: "Acme Git", kind: "gitlab" },
      { host: "issues.acme.internal", provider: "Acme Issue", kind: "issue" },
      { host: "", provider: "Invalid" },
      "not-an-object",
    ]);
    assert.equal(rules.length, 2);
    const parsed = parseLinks(
      "请看 https://git.acme.internal/core/api/-/merge_requests/42 和 https://issues.acme.internal/browse/ENG-108 以及 https://github.com/fluxvita/batolin/pull/387",
      rules,
    );
    assert.deepEqual(
      parsed.map((x) => ({ provider: x.provider, label: x.label })),
      [
        { provider: "Acme Git", label: "core/api !42" },
        { provider: "Acme Issue", label: "ENG-108" },
        { provider: "GitHub", label: "fluxvita/batolin #387" },
      ],
    );

    const meta = extractSeatSignalsMeta({
      signals: {
        badges: [
          { label: "CI 24/24", tone: "ok" },
          { label: "drift", tone: "warn" },
          { label: "bad-tone-fallback", tone: "unknown" },
        ],
        links: [
          {
            label: "MR !42",
            provider: "Acme Git",
            url: "https://git.acme.internal/core/api/-/merge_requests/42",
          },
          { label: "xss", url: "javascript:alert(1)" },
          { label: "data-uri", url: "data:text/html,hi" },
          { label: "local-file", url: "file:///etc/passwd" },
        ],
      },
    });
    assert.ok(meta !== null);
    assert.deepEqual(meta.badges, [
      { label: "CI 24/24", tone: "ok" },
      { label: "drift", tone: "warn" },
      { label: "bad-tone-fallback", tone: "info" },
    ]);
    assert.equal(meta.links.length, 1);
    assert.equal(meta.links[0]?.provider, "Acme Git");
    assert.equal(meta.links[0]?.label, "MR !42");
  });

  it("extracts distinct human session_name via seatTitle while ignoring defaults", () => {
    assert.equal(seatTitle({ seat: "ui-ux", session_name: "UI · 控制台" }), "UI · 控制台");
    assert.equal(seatTitle({ seat: "router", session_name: "总控调度" }, "router"), "总控调度");
    assert.equal(seatTitle({ seat: "dev", session_name: "dev" }, "dev"), null);
    assert.equal(seatTitle({ seat: "dev", session_name: "default:dev" }, "dev"), null);
    assert.equal(seatTitle({ seat: "dev", session_name: null }, "dev"), null);
    assert.equal(seatTitle({ seat: "dev", session_name: "   " }, "dev"), null);
    assert.equal(seatTitle(undefined, "dev"), null);
  });

  it("detects cross-seat handoffs, >=85% overload, and irreversible external actions via analyzeDecisionOption", () => {
    const objs = new Map([
      [
        "social-growth",
        {
          seat: "social-growth",
          session_name: "热点传播",
          state: "idle",
          instance: {},
          signals: { context_window: { used_percentage: 27 } },
        },
      ],
      [
        "growth",
        {
          seat: "growth",
          session_name: "增长与官网",
          state: "working",
          instance: {},
          signals: { context_window: { used_percentage: 99 } },
        },
      ],
    ]);

    // Safe same-seat draft option -> low risk (1-click)
    const safe = analyzeDecisionOption(
      {
        id: "pivot",
        label: "起草跨模型迁移中立传播包",
        desc: "由热点传播起草草稿，仅出草稿不外发。",
        recommended: true,
      },
      "social-growth",
      objs,
    );
    assert.equal(safe.targetSeat, "social-growth");
    assert.equal(safe.isCrossSeat, false);
    assert.equal(safe.isOverloaded, false);
    assert.equal(safe.highRisk, false);

    // Hidden cross-seat handoff to 99%-context seat -> flagged highRisk!
    const cross = analyzeDecisionOption(
      {
        id: "blog",
        label: "先消化 OpenAI 资产：出配图 + 把文章交「增长与官网」落成常青博客",
        desc: "落盘官网 /blog/ 仓库。",
        recommended: false,
      },
      "social-growth",
      objs,
    );
    assert.equal(cross.targetSeat, "growth");
    assert.equal(cross.isCrossSeat, true);
    assert.equal(cross.targetPct, 99);
    assert.equal(cross.isOverloaded, true);
    assert.equal(cross.highRisk, true);
    assert.ok(cross.confirmPrompt.includes("增长与官网"));
    assert.ok(cross.confirmPrompt.includes("99%"));

    // Irreversible external send -> flagged highRisk!
    const ext = analyzeDecisionOption(
      {
        id: "send_email",
        label: "三封全按定稿发信",
        desc: "通过官方邮箱发送给开发者。",
        recommended: true,
        action_scope: "external",
      },
      "social-growth",
      objs,
    );
    assert.equal(ext.isIrreversible, true);
    assert.equal(ext.highRisk, true);

    // Conversation UUID target_route resolves to matching seat's human title & live context (not raw 36-char UUID)
    const uuidObjs = new Map<string, Record<string, unknown>>([
      ...objs,
      [
        "ide-11387a25",
        {
          seat: "ide-11387a25",
          session_name: "SaveSlot 0.6.0 OSS",
          session_id: "11387a25-b7ad-4475-a010-ced33db37cde",
          state: "working",
          instance: {},
          signals: { context_window: { used_percentage: 49 } },
        },
      ],
    ]);
    const uuidKnown = analyzeDecisionOption(
      {
        id: "rebase_pr",
        label: "立即 rebase #1310 & #1311 并续跑 PR 3",
        desc: "由开源 0.6.0 会话承接。",
        recommended: true,
        target_route: "11387a25-b7ad-4475-a010-ced33db37cde",
      },
      "social-growth",
      uuidObjs,
    );
    assert.equal(uuidKnown.targetSeat, "ide-11387a25");
    assert.equal(uuidKnown.targetTitle, "SaveSlot 0.6.0 OSS");
    assert.equal(uuidKnown.isCrossSeat, true);
    assert.equal(uuidKnown.targetPct, 49);

    // Same-seat UUID target_route does NOT trigger false cross-seat handoff
    const uuidSelf = analyzeDecisionOption(
      {
        id: "stay_self",
        label: "本会话直接续跑",
        desc: "",
        recommended: false,
        target_route: "11387a25-b7ad-4475-a010-ced33db37cde",
      },
      "ide-11387a25",
      uuidObjs,
    );
    assert.equal(uuidSelf.targetSeat, "ide-11387a25");
    assert.equal(uuidSelf.isCrossSeat, false);

    // Unmatched raw UUID falls back to compact 8-char label instead of 36-char UUID
    const uuidUnknown = analyzeDecisionOption(
      {
        id: "orphan",
        label: "转派给离线会话",
        desc: "",
        recommended: false,
        target_route: "deadbeef-1234-5678-90ab-cdef01234567",
      },
      "social-growth",
      uuidObjs,
    );
    assert.equal(uuidUnknown.targetTitle, "会话 deadbeef");
  });

  it("extracts seatCompletion, evaluates unread state, and merges natural completions into collectReviewItems", () => {
    const devObj = {
      seat: "dev",
      session_name: "核心开发",
      state: "idle",
      instance: {},
      signals: {
        last_completion: {
          id: "cid-1:step:42",
          step: 42,
          finished_at: "2026-12-21T03:50:00.000Z",
          duration_ms: 48_000,
          tool_steps: 5,
          kind: "delivered",
          substantive: true,
          unread: true,
          prompt_preview: "重构渲染管线",
          title: "渲染管线已重构并跑绿 55 项单测",
          summary: "渲染管线已重构并跑绿 55 项单测",
          body: "## 结案\n- 全部通过",
        },
      },
    };
    const askObj = {
      seat: "design",
      session_name: "UI 方案",
      state: "idle",
      instance: {},
      signals: {
        last_completion: {
          id: "cid-2:step:18",
          step: 18,
          finished_at: "2026-12-21T03:52:00.000Z",
          duration_ms: 22_000,
          tool_steps: 3,
          kind: "needs_input",
          substantive: true,
          unread: true,
          prompt_preview: "看下配色方案",
          title: "给出两套配色方案，你偏好哪一套？",
          summary: "给出两套配色方案，你偏好哪一套？",
          body: "方案 A 或方案 B，你偏好哪一套？",
        },
      },
    };
    const busyObj = {
      ...devObj,
      seat: "busy",
      state: "working",
    };

    const c = seatCompletion(devObj);
    assert.ok(c !== null);
    assert.equal(c.id, "cid-1:step:42");
    assert.equal(c.substantive, true);
    assert.equal(isSeatUnreadCompletion(devObj, new Set()), true);
    assert.equal(isSeatUnreadCompletion(devObj, new Set(["cid-1:step:42"])), false);
    assert.equal(isSeatUnreadCompletion(busyObj, new Set()), false, "working seat is never unread");

    const snaps = [
      {
        line: "my-fleet",
        objects: new Map<string, Record<string, unknown>>([
          ["dev", devObj],
          ["design", askObj],
          ["busy", busyObj],
        ]),
        threads: new Map(),
      },
    ];
    const items = collectReviewItems(snaps, new Set(), new Set());
    assert.equal(items.length, 2);
    assert.equal(items[0]?.seat, "design");
    assert.equal(items[0]?.itemKind, "completion");
    assert.equal(items[0]?.completionKind, "needs_input");
    assert.equal(items[1]?.seat, "dev");
    assert.equal(items[1]?.completionKind, "delivered");

    // Marking design as acked immediately removes it from review inbox
    const afterAck = collectReviewItems(snaps, new Set(), new Set(["cid-2:step:18"]));
    assert.equal(afterAck.length, 1);
    assert.equal(afterAck[0]?.seat, "dev");
  });

  it("classifies native IDE ask_question signals without redundant tool prefix", () => {
    const states = new Map<string, Record<string, unknown>>([
      [
        "social-growth",
        {
          seat: "social-growth",
          session_name: "热点传播",
          state: "blocked",
          instance: {},
          waiting_for: "[IDE 提问 · 共 3 题] 开始发之前确认一下发布范围与账号",
          attention: { kind: "question", since: "2026-12-21T04:36:29.000Z" },
          signals: {
            question: {
              kind: "question",
              priority: "P1",
              tool: "ask_question",
              tool_use_id: "ask_step_257",
              ref: "IDE 提问 · 3 题",
              title: "[IDE 提问 · 共 3 题] 开始发之前确认一下发布范围与账号",
              text: "[IDE 提问 · 共 3 题] 开始发之前确认一下发布范围与账号",
              detail: "**1/3 · 开始发之前确认一下发布范围与账号**",
              options: [],
            },
          },
        },
      ],
    ]);
    const items = attentionItems(states, new Map(), "mac");
    assert.equal(items.length, 1);
    assert.equal(items[0]?.kind, "question");
    assert.equal(items[0]?.priority, "P1");
    assert.equal(items[0]?.badge, "IDE 提问");
    assert.equal(items[0]?.actionLabel, "去 IDE 回答");
    assert.equal(items[0]?.actionType, "attach");
    assert.equal(items[0]?.detail.startsWith("[ask_question]"), false);
    assert.ok(items[0]?.detail.includes("共 3 题"));
  });

  it("lays out L2 Squad Folders (expanded + collapsed anchor routing + ungrouped) and Star-Island ghost slot", () => {
    const objs = [
      { seat: "router", state: "idle", instance: {} },
      {
        seat: "growth",
        state: "working",
        instance: {},
        signals: {
          group: { id: "sq-growth", name: "增长与传播", color: "gold", collapsed: false },
        },
      },
      {
        seat: "social",
        state: "blocked",
        instance: {},
        signals: {
          group: { id: "sq-growth", name: "增长与传播", color: "gold", collapsed: false },
        },
      },
      {
        seat: "ui-ux",
        state: "idle",
        instance: {},
        signals: { group: { id: "sq-ui", name: "控制台 UI", color: "sky", collapsed: true } },
      },
      { seat: "qa", state: "idle", instance: {} },
    ];
    assert.deepEqual(seatGroup(objs[1]), {
      id: "sq-growth",
      name: "增长与传播",
      color: "gold",
      collapsed: false,
    });
    const lay = territoryLayout({
      objects: objs,
      rules: {
        version: 2,
        star: { hub: "router" },
        squads: [
          { id: "sq-growth", name: "增长与传播", color: "gold" },
          { id: "sq-ui", name: "控制台 UI", color: "sky", collapsed: true },
        ],
      },
      localDevice: "mac",
      me: "operator",
      width: 1100,
    });
    assert.equal(lay.enclosures.length, 0, "squad folders replace single-device outer box");
    assert.equal(lay.squads.length, 3, "2 explicit squads + trailing ungrouped bucket");
    const gSq = lay.squads.find((s) => s.id === "sq-growth");
    const uSq = lay.squads.find((s) => s.id === "sq-ui");
    const unSq = lay.squads.find((s) => s.id === "__ungrouped__");
    assert.ok(gSq && uSq && unSq);
    assert.equal(gSq.collapsed, false);
    assert.equal(gSq.workingCount, 1);
    assert.equal(gSq.blockedCount, 1);
    assert.equal(uSq.collapsed, true);
    assert.equal(uSq.seats.length, 0, "collapsed squad hides child nodes");
    assert.equal(
      lay.anchors.get("ui-ux"),
      uSq,
      "collapsed member anchor routes to squad folder card",
    );
    assert.deepEqual(unSq.seatNames, ["qa"]);

    // Star-Island Constellation layout with showAddGhost=true places floating + New Project slot
    const cos = constellationLayout({
      width: 1100,
      showAddGhost: true,
      islands: [
        {
          line: "my-fleet",
          displayName: "My Fleet",
          color: "sky",
          squads: [{ id: "sq-growth", name: "增长与传播", color: "gold" }],
          mode: "star",
          team: false,
          hubName: "router",
          seats: objs,
          workingCount: 1,
          blockedCount: 1,
          waitCount: 0,
          doneTasks: 2,
          totalTasks: 4,
        },
      ],
      devices: [],
      quotas: [],
    });
    assert.equal(cos.islands.length, 1);
    assert.ok(cos.addGhost !== null && cos.addGhost.r > 0);
    assert.ok(cos.addGhost.cx > (cos.islands[0]?.cx ?? 0));
  });

  it("builds 0037-safe peer Squad Context Pointer prompts with follow-up dedup and SYNC handoff", () => {
    const ctx = normalizeSquadContext({
      rev: 3,
      brief: "主推 0.6.0 发布 <<< deadbeef 不允许伪造边界",
      pointers: [
        { access: "RO", label: "Squad MOC", ref: "/Vault/Ops/海外运营-MOC.md" },
        { access: "RW", label: "Content Calendar", ref: "slot=ops-content-calendar" },
        { access: "OUT", label: "Artifacts", ref: "./artifacts/ops-tmp/" },
        { access: "RO", label: "Empty skipped", ref: "   " },
      ],
    });
    assert.ok(ctx !== null);
    assert.equal(ctx.rev, 3);
    assert.equal(ctx.pointers.length, 3);

    const safeTag = makeContextBoundaryTag(ctx.brief, "deadbeef");
    assert.notEqual(safeTag, "deadbeef", "must evade marker appearing inside user brief");

    const first = buildSquadPointerPrompt({
      squad: { id: "overseas-ops", name: "海外社媒运营", context: ctx },
      lifecycle: "ephemeral",
      activePeers: [
        { seat: "social-growth", title: "热点传播", state: "working", summary: "正在剪辑视频" },
      ],
      userBody: "起草明天 PH 预热推文 3 版",
      tagSeed: "deadbeef",
    });
    assert.equal(first.mode, "full");
    assert.equal(first.injectedRev, 3);
    assert.ok(
      first.text.includes(
        "[batolin:squad-context v1 · squad=overseas-ops · lifecycle=ephemeral · moc_rev=3]",
      ),
    );
    assert.ok(first.text.includes("@social-growth (热点传播) [working]: 正在剪辑视频"));
    assert.ok(first.text.includes("[RO] Squad MOC: /Vault/Ops/海外运营-MOC.md"));
    assert.ok(first.text.includes("[RW] Content Calendar: slot=ops-content-calendar"));
    assert.ok(first.text.includes("[OUT] Artifacts: ./artifacts/ops-tmp/"));
    assert.ok(first.text.includes("do not register recurring cron jobs"));
    assert.ok(first.text.includes(`<<< ${safeTag}`));
    assert.ok(first.text.endsWith("起草明天 PH 预热推文 3 版"));

    const second = buildSquadPointerPrompt({
      squad: { id: "overseas-ops", name: "海外社媒运营", context: ctx },
      lifecycle: "ephemeral",
      userBody: "把第 2 版语气再收敛一点",
      injectedRev: 3,
    });
    assert.equal(second.mode, "none");
    assert.equal(second.text, "把第 2 版语气再收敛一点");

    const delta = buildSquadPointerPrompt({
      squad: { id: "overseas-ops", name: "海外社媒运营", context: { ...ctx, rev: 4 } },
      lifecycle: "ephemeral",
      userBody: "再补一个 Reddit 标题",
      injectedRev: 3,
    });
    assert.equal(delta.mode, "delta");
    assert.equal(delta.injectedRev, 4);
    assert.ok(
      delta.text.includes("[batolin:squad-context delta · squad=overseas-ops · moc_rev=3->4]"),
    );

    const reply =
      "已完成三版草稿。\n\n### SYNC\n- 产出 3 版草稿：./artifacts/ph.md\n- 已更新 SaveSlot rec_9081";
    const summary = extractSyncSummary(reply);
    assert.ok(summary.startsWith("- 产出 3 版草稿"));
    const notice = buildPeerSyncNotice({
      squad: { id: "overseas-ops", name: "海外社媒运营" },
      fromSeat: "tmp-ph-01",
      taskTitle: "PH 预热推文",
      summary,
      tagSeed: "abcd1234",
    });
    assert.ok(
      notice.includes(
        "[batolin:squad-sync · squad=overseas-ops · from=@tmp-ph-01 · task_status=done]",
      ),
    );
    assert.ok(notice.includes("<<< abcd1234"));
    assert.ok(notice.includes("rec_9081"));

    assert.equal(extractSeatEphemeral(undefined), null);
    assert.equal(extractSeatEphemeral({ signals: { ephemeral: { active: false } } }), null);
    const eph = extractSeatEphemeral({
      signals: {
        ephemeral: {
          squad_id: "overseas-ops",
          task_title: "PH 预热",
          notify_peers: ["social-growth"],
          injected_rev: 3,
        },
      },
    });
    assert.deepEqual(eph, {
      squadId: "overseas-ops",
      taskTitle: "PH 预热",
      notifyPeers: ["social-growth"],
      createdAt: null,
      injectedRev: 3,
    });
  });

  it("supports multi-peer, cross-squad, ungrouped, and blank temporary sessions with real context anchors", () => {
    const objects = new Map<string, Record<string, unknown>>([
      [
        "community-ops",
        {
          seat: "community-ops",
          instance: { pid: 1 },
          state: "working",
          session_name: "社区运营",
          signals: {
            activity: { last_tool: "write_file" },
            transcript: [
              { kind: "assistant", text: "正在剪辑 PH 发布宣传视频，已完成前 30 秒脚本。" },
            ],
            context_anchors: {
              transcript_path: "/home/alice/.agent/brain/conv-1/transcript.jsonl",
              artifact_dir: "/home/alice/.agent/brain/conv-1",
              cwd: "/home/alice/projects/app",
            },
          },
        },
      ],
      [
        "dev-core",
        {
          seat: "dev-core",
          instance: { pid: 2 },
          state: "idle",
          session_name: "核心开发",
          signals: {
            last_completion: {
              id: "c1",
              title: "API 0.6 就绪",
              summary: "所有接口通过集成测试，等待发布说明",
              finished_at: "2026-12-22T10:00:00Z",
            },
            context_anchors: {
              transcript_path: "/home/alice/.agent/brain/conv-2/transcript.jsonl",
            },
          },
        },
      ],
      [
        "old-seat",
        {
          seat: "old-seat",
          instance: { pid: 3 },
          state: "stopped",
          signals: { archived: true },
        },
      ],
    ]);

    // Multi-peer leading mentions (ID + display title) strip cleanly, archived seats ignored
    const leading = parseRescuePeerMentions(
      "@community-ops @核心开发 @old-seat 起草今晚发版推文",
      objects,
    );
    assert.deepEqual(leading.peers, ["community-ops", "dev-core"]);
    assert.equal(leading.cleanBody, "@old-seat 起草今晚发版推文");

    const cleanLead = parseRescuePeerMentions("@社区运营 @dev-core 起草今晚发版推文", objects);
    assert.deepEqual(cleanLead.peers, ["community-ops", "dev-core"]);
    assert.equal(cleanLead.cleanBody, "起草今晚发版推文");

    // Mid-sentence mentions preserve natural prose
    const mid = parseRescuePeerMentions("参考 @核心开发 进展帮 @社区运营 写一版公告", objects);
    assert.deepEqual(mid.peers, ["dev-core", "community-ops"]);
    assert.equal(mid.cleanBody, "参考 @核心开发 进展帮 @社区运营 写一版公告");

    // 0 mentions -> blank project-level temporary session
    const none = parseRescuePeerMentions("帮我临时算一下本月预算", objects);
    assert.deepEqual(none.peers, []);
    assert.equal(none.cleanBody, "帮我临时算一下本月预算");

    // Context anchor extraction
    const a1 = extractSeatContextAnchor("community-ops", objects.get("community-ops"), "运营组");
    assert.equal(a1.state, "working");
    assert.equal(a1.activeTool, "write_file");
    assert.equal(a1.transcriptPath, "/home/alice/.agent/brain/conv-1/transcript.jsonl");
    assert.equal(a1.artifactDir, "/home/alice/.agent/brain/conv-1");
    assert.equal(a1.cwd, "/home/alice/projects/app");
    assert.ok(a1.recentSummary?.includes("前 30 秒脚本"));

    const a2 = extractSeatContextAnchor("dev-core", objects.get("dev-core"), null);
    assert.equal(a2.squadName, null);
    assert.ok(a2.recentSummary?.includes("接口通过集成测试"));

    // Cross-squad + ungrouped multi-peer prompt includes Layer 1 anchors, concurrency guard, & merged squad pointers
    const sqOps = {
      id: "ops",
      name: "运营组",
      context: normalizeSquadContext({
        rev: 2,
        brief: "严禁承诺未上线功能",
        pointers: [{ label: "SOP", ref: "/docs/ops-sop.md", access: "RO" }],
      }),
    };
    const sqEng = {
      id: "eng",
      name: "研发组",
      context: normalizeSquadContext({
        rev: 3,
        brief: "版本号统一 0.6.0",
        pointers: [
          { label: "SOP", ref: "/docs/ops-sop.md", access: "RO" },
          { label: "Release Notes", ref: "/docs/changelog.md", access: "RW" },
        ],
      }),
    };
    const prompt = buildSquadPointerPrompt({
      squad: sqOps,
      squads: [sqOps, sqEng],
      lifecycle: "ephemeral",
      focalPeers: [a1, a2],
      activePeers: [
        { seat: "community-ops", state: "working", summary: "duplicate should be skipped" },
        { seat: "qa-bot", title: "QA", state: "working", summary: "running smoke" },
      ],
      userBody: "起草发版推文",
    });
    assert.equal(prompt.mode, "full");
    assert.equal(prompt.injectedRev, 3);
    assert.ok(prompt.text.includes('bridging squads: "运营组", "研发组"'));
    assert.ok(
      prompt.text.includes(
        "Transcript (read-only): /home/alice/.agent/brain/conv-1/transcript.jsonl",
      ),
    );
    assert.ok(prompt.text.includes("Artifacts dir: /home/alice/.agent/brain/conv-1"));
    assert.ok(prompt.text.includes("Concurrency guard: this peer is currently active"));
    assert.ok(prompt.text.includes("@qa-bot (QA) [working]: running smoke"));
    // Focal peer is NOT duplicated under active peers
    assert.ok(!prompt.text.includes("duplicate should be skipped"));
    // Deduplicated shared pointers across both squads
    assert.equal(prompt.text.split("/docs/ops-sop.md").length - 1, 1);
    assert.ok(prompt.text.includes("[研发组] Release Notes: /docs/changelog.md"));
    assert.ok(prompt.text.includes('Pinned brief for "运营组"'));
    assert.ok(prompt.text.includes('Pinned brief for "研发组"'));

    // Blank project-level temporary session (no squad, no focal peers)
    const blank = buildSquadPointerPrompt({
      squad: { id: "ad-hoc", name: "Demo Project", context: null },
      squads: [{ id: "ad-hoc", name: "Demo Project", context: null }],
      lifecycle: "ephemeral",
      focalPeers: [],
      activePeers: [],
      userBody: "临时算一下数据",
    });
    assert.ok(blank.text.includes('temporary helper session in project "Demo Project"'));
    assert.ok(blank.text.includes("do not register recurring cron jobs"));
    assert.ok(blank.text.endsWith("临时算一下数据"));
  });

  it("does not misclassify an ordinary router->seat dispatch as a second person_msg decision when the seat blocks on an approval", () => {
    const states = new Map<string, Record<string, unknown>>([
      ["router", { seat: "router", state: "working", instance: { pid: 100 } }],
      [
        "ui-ux",
        {
          seat: "ui-ux",
          state: "blocked",
          instance: { pid: 200 },
          attention: { kind: "question", since: "2026-12-23T02:15:02.050Z" },
          waiting_for: "[P1 !702 门禁全绿待提审] 请确认是否提审",
          signals: {
            question: {
              kind: "question",
              priority: "P1",
              approval_id: "apr_cloud702_undraft_review",
              title: "[P1 !702 门禁全绿待提审] 请确认是否提审",
              text: "[P1 !702 门禁全绿待提审] 请确认是否提审",
              options: [{ id: "approve", label: "通过并提审", recommended: true }],
            },
          },
        },
      ],
    ]);

    const messages = [
      msg({
        id: "ax_dsp_root_dsp_175",
        ts: "2026-12-23T02:15:02.007Z",
        subject: "seat.router",
        from: source("github"),
        origin: "external",
        body: "[fluxvita/saveslot#1311 & #1379] 变基对齐契约",
      }),
      msg({
        id: "ax_dsp_hand_dsp_175",
        ts: "2026-12-23T02:15:02.007Z",
        subject: "seat.ui-ux",
        from: seat("router"),
        origin: "session",
        refs: ["ax_dsp_root_dsp_175"],
        body: "[fluxvita/saveslot#1311 & #1379] 派给 11387a25：依次将 #1311 与 #1379 变基到最新 main",
      }),
      msg({
        id: "ax_apr_q_apr_cloud702_undraft_review",
        ts: "2026-12-23T02:15:02.050Z",
        subject: "person.zyr",
        from: seat("ui-ux"),
        origin: "session",
        kind: "question",
        body: "[P1] !702 门禁全绿待提审",
      }),
    ];

    const threads = buildThreads(messages, states);
    assert.equal(
      threads.get("ax_dsp_hand_dsp_175")?.status,
      "quiet",
      "ordinary dispatch must not be blamed as needs_you when seat has its own question thread",
    );
    assert.equal(threads.get("ax_apr_q_apr_cloud702_undraft_review")?.status, "needs_you");
    assert.equal(threads.get("ax_apr_q_apr_cloud702_undraft_review")?.needsSource, "message");

    const items = attentionItems(states, threads, "mac-mini");
    assert.equal(
      items.length,
      1,
      "must emit exactly 1 decision card, never a duplicate dispatch card",
    );
    assert.equal(items[0]?.kind, "question");
    assert.equal(items[0]?.seat, "ui-ux");
    assert.equal(items[0]?.threadId, "ax_apr_q_apr_cloud702_undraft_review");

    // Even when a newer dispatch arrives AFTER the approval while ui-ux is still blocked,
    // the approval thread stays covered and total decisions remain 1.
    const threadsWithNewerDispatch = buildThreads(
      [
        ...messages,
        msg({
          id: "ax_dsp_hand_dsp_176",
          ts: "2026-12-23T02:15:10.000Z",
          subject: "seat.ui-ux",
          from: seat("router"),
          origin: "session",
          body: "下一单排队任务",
        }),
      ],
      states,
    );
    const itemsAfterNewerDispatch = attentionItems(states, threadsWithNewerDispatch, "mac-mini");
    assert.equal(itemsAfterNewerDispatch.length, 1);
    assert.equal(itemsAfterNewerDispatch[0]?.kind, "question");
    assert.equal(itemsAfterNewerDispatch[0]?.threadId, "ax_apr_q_apr_cloud702_undraft_review");
  });

  it("never duplicates seat-level failed/permission blockers as person_msg, while preserving standalone person messages", () => {
    const states = new Map<string, Record<string, unknown>>([
      ["build", { seat: "build", state: "failed", instance: { pid: 10 }, waiting_for: "exit 1" }],
      ["ops", { seat: "ops", state: "idle", instance: { pid: 20 } }],
    ]);
    const threads = buildThreads(
      [
        msg({
          id: "build_dsp",
          ts: "2026-12-23T03:00:00Z",
          subject: "seat.build",
          from: seat("router"),
          origin: "session",
          body: "Run release build",
        }),
        msg({
          id: "ops_q",
          ts: "2026-12-23T03:01:00Z",
          subject: "person.zyr",
          from: seat("ops"),
          origin: "session",
          kind: "question",
          body: "要顺手清理旧镜像吗？",
        }),
      ],
      states,
    );
    assert.equal(threads.get("build_dsp")?.status, "needs_you");
    assert.equal(threads.get("build_dsp")?.needsSource, "seat");
    assert.equal(threads.get("ops_q")?.status, "needs_you");
    assert.equal(threads.get("ops_q")?.needsSource, "message");

    const items = attentionItems(states, threads, "mac-mini");
    assert.deepEqual(
      items.map((i) => [i.kind, i.seat ?? i.threadId]),
      [
        ["failed", "build"],
        ["person_msg", "ops_q"],
      ],
    );
  });

  it("plans Plan A lossless handover (direct prep to old seat + hub sync) and falls back to Plan B when unresponsive", () => {
    const outreachSeat = {
      seat: "user-outreach",
      session_name: "用户拆解",
      session_id: "1072a1dd-ce28-483c-a7c9-76e8b6fbb8e4",
      state: "idle",
      instance: { pid: 1 },
      signals: {
        context_anchors: {
          transcript_path: "/home/u/.agent/brain/1072a1dd/transcript.jsonl",
          artifact_dir: "/home/u/.agent/brain/1072a1dd",
          cwd: "/home/u/work/outreach",
        },
      },
    };
    const routerSeat = {
      seat: "router",
      session_name: "总控调度",
      session_id: "beeef08f-1e18-4c06-bf4d-de82d2f9c621",
      state: "idle",
      instance: { pid: 2 },
    };

    // 1. Alive seat on Star line -> Plan A: Stage 1 goes directly to old seat, plus hubSync to router
    const planA = planSeatHandover({
      seat: "user-outreach",
      seatObj: outreachSeat,
      seatThreads: [],
      ctxPct: 82,
      hubSeat: "router",
      hubObj: routerSeat,
      fallbackSpawnSeat: "agy-2",
      dateStr: "2026-12-23",
    });
    assert.equal(planA.strategy, "plan_a");
    assert.equal(planA.handoverPath, "/home/u/.agent/brain/1072a1dd/handover-2026-12-23.md");
    assert.equal(planA.primary.targetSeat, "user-outreach");
    assert.equal(planA.primary.phase, "prep");
    assert.equal(planA.primary.isSpawn, false);
    assert.ok(planA.primary.body.includes("handover-2026-12-23.md"));
    assert.ok(planA.primary.body.includes("beeef08f-1e18-4c06-bf4d-de82d2f9c621"));
    assert.ok(planA.primary.body.includes("@router（总控调度）"));
    assert.ok(planA.hubSync !== null);
    assert.equal(planA.hubSync.targetSeat, "router");
    assert.ok(planA.hubSync.body.includes("第一棒交接整理指令已直接下发给原席位"));
    assert.ok(planA.hubSync.body.includes("/home/u/.agent/brain/1072a1dd/transcript.jsonl"));
    assert.ok(
      planA.hubSync.body.includes("replace-route") || planA.hubSync.body.includes("原子路由替换"),
    );

    // 2. Alive seat on Mesh line (no hub) -> Plan A prep to old seat only, hubSync is null
    const planAMesh = planSeatHandover({
      seat: "user-outreach",
      seatObj: outreachSeat,
      seatThreads: [],
      ctxPct: 86,
      hubSeat: null,
      fallbackSpawnSeat: "agy-2",
      dateStr: "2026-12-23",
    });
    assert.equal(planAMesh.strategy, "plan_a");
    assert.equal(planAMesh.primary.targetSeat, "user-outreach");
    assert.equal(planAMesh.hubSync, null);
    assert.ok(!planAMesh.primary.body.includes("通知总控"));

    // 3. Dead/failed seat on Star line -> Plan B fallback directly to hub with read-only anchors
    const planBHub = planSeatHandover({
      seat: "user-outreach",
      seatObj: { ...outreachSeat, state: "failed" },
      seatThreads: [],
      ctxPct: 95,
      hubSeat: "router",
      hubObj: routerSeat,
      fallbackSpawnSeat: "agy-2",
      dateStr: "2026-12-23",
    });
    assert.equal(planBHub.strategy, "plan_b_hub");
    assert.equal(planBHub.primary.targetSeat, "router");
    assert.equal(planBHub.primary.isSpawn, false);
    assert.equal(planBHub.hubSync, null);
    assert.ok(planBHub.primary.body.includes("跳过第一棒"));
    assert.ok(planBHub.primary.body.includes("/home/u/.agent/brain/1072a1dd/transcript.jsonl"));

    // 4. Maxed 100% seat on Mesh line -> Plan B spawns collision-free wildcard seat with anchors
    const planBSpawn = planSeatHandover({
      seat: "user-outreach",
      seatObj: outreachSeat,
      seatThreads: [],
      ctxPct: 100,
      hubSeat: null,
      fallbackSpawnSeat: "agy-2",
      dateStr: "2026-12-23",
    });
    assert.equal(planBSpawn.strategy, "plan_b_spawn");
    assert.equal(planBSpawn.primary.targetSeat, "agy-2");
    assert.equal(planBSpawn.primary.isSpawn, true);
    assert.equal(planBSpawn.hubSync, null);
    assert.ok(planBSpawn.primary.body.includes("兜底直切"));
    assert.ok(planBSpawn.primary.body.includes("/home/u/.agent/brain/1072a1dd/transcript.jsonl"));

    // Direct hub sync builder smoke check
    const syncText = buildHandoverHubSyncPrompt({
      strategy: "plan_a",
      fromSeat: "user-outreach",
      seatObj: outreachSeat,
      seatThreads: [],
      ctxPct: 82,
      handoverPath: "/tmp/handover.md",
      hubSeat: "router",
    });
    assert.ok(syncText.includes("/tmp/handover.md"));
  });

  it("matches direct IDE replies to pending decisions without falsely flagging newer approvals or ask_question", () => {
    const seatObj = {
      seat: "user-outreach",
      state: "blocked",
      instance: { pid: 1 },
      signals: {
        last_ide_reply: {
          at: "2026-12-23T03:31:44.000Z",
          text: "确认",
          running: true,
        },
        question: {
          kind: "question",
          priority: "P1",
          approval_id: "apr_1",
          created_at: "2026-12-23T03:26:28.000Z",
          title: "[P1 勘误终稿待批外发] Barry & Dimi",
          text: "[P1 勘误终稿待批外发] Barry & Dimi",
          ide_activity: {
            at: "2026-12-23T03:31:44.000Z",
            text: "确认",
            running: true,
          },
          options: [{ id: "send", label: "发送", recommended: true }],
        },
      },
    };
    const nowMs = Date.parse("2026-12-23T03:32:17.000Z");
    const sq = seatQuestion(seatObj);
    assert.equal(sq?.approvalId, "apr_1");
    assert.equal(sq?.ideActivity?.text, "确认");
    assert.equal(seatIdeReply(seatObj)?.running, true);

    // 1. Direct question signal with ide_activity -> running label
    const m1 = matchIdeActivityForDecision(seatObj, sq, null, nowMs);
    assert.ok(m1 !== null);
    assert.equal(m1.label, "IDE 已介入 · 执行中");

    // 2. Sibling person_msg created BEFORE IDE reply -> shows reply preview when idle
    const idleSeat = {
      ...seatObj,
      signals: {
        last_ide_reply: { at: "2026-12-23T03:31:44.000Z", text: "确认", running: false },
      },
    };
    const m2 = matchIdeActivityForDecision(idleSeat, null, "2026-12-23T03:26:28.000Z", nowMs);
    assert.equal(m2?.label, "IDE 已介入「确认」");

    // 3. Newer approval created AFTER IDE reply -> must NOT show false IDE engagement
    const mNewer = matchIdeActivityForDecision(idleSeat, null, "2026-12-23T03:32:00.000Z", nowMs);
    assert.equal(mNewer, null);

    // 4. Native IDE ask_question never gets duplicate IDE-engaged badge
    const mAsk = matchIdeActivityForDecision(
      idleSeat,
      {
        kind: "question",
        tool: "ask_question",
        toolUseId: "ask_1",
        title: "Q",
        text: "Q",
        detail: null,
        priority: "P1",
        ref: null,
        url: null,
        options: [],
        optionItems: [],
      },
      "2026-12-23T03:20:00.000Z",
      nowMs,
    );
    assert.equal(mAsk, null);
  });
});
