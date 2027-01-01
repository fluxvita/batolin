// Consensus UI data-layer tests (decision 0034):
// - Honest 4-state threads (zero regex/reply heuristics, explicit kind, external/system ignored,
//   manual close, parent independence, 24h stale quiet fold).
// - Device coverage, hard participants excluding hub, attention strip, 3-tier fleet density with
//   abnormal pop-out, anti-split-brain dispatch guard.
// - Static topology star vs mesh separation (no fake hub bus on mesh; static rule edges & prefixes).
// - Keyed DOM list reconciliation preserving node identity across updates/reorders.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { EMPTY_DIRECTORY, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import type { RemoteAccount } from "../src/cloud/account-link.ts";
import { collaboratorView } from "../src/hub/control/plane.ts";
import type { AccountStatus } from "../src/local/admin.ts";
import { notice } from "../src/local/format.ts";
import { rulesDocument } from "../src/local/line-requests.ts";
import type { SeatSignals } from "../src/local/signals.ts";
import {
  classifyInteriorTier,
  fourPointStarD,
  seatVisualState,
} from "../src/ui/page/constellation-interior.js";
import { keyedList } from "../src/ui/page/dom.js";
import {
  analyzeCoastlineExposure,
  analyzeDecisionOption,
  computePowerVoronoiPebble,
  constellationLayout,
  context,
  contextHealth,
  floorSubHundredPercent,
  formatTranscriptTime,
  groupTranscriptTurns,
  hasOverlappingCosmosPebbles,
  hostCapabilities,
  inbox,
  isAskQuestionTool,
  isForeignSeat,
  layout,
  normalizePriority,
  normalizeTranscript,
  parseAskQuestionPayload,
  pebbleRadiusForSeats,
  polygonToFilletedPath,
  SOFT_COSMOS_CONFIG,
  seatLines,
  seatQuestion,
  seatTitle,
  stepSoftCosmosPhysics,
  territoryLayout,
  topology,
} from "../src/ui/page/graph.js";
import { hostIconName } from "../src/ui/page/icons.js";
import {
  activeSnoozeEntries,
  formatHistoryTime,
  isSnoozed,
  recordDecisionHistory,
  snoozeKey,
} from "../src/ui/page/notify.js";
import {
  accountQuotaPools,
  activeFlowEdges,
  attentionItems,
  buildDieTiles,
  buildFleetModel,
  buildThreads,
  campaigns,
  classifyWebAlertState,
  computeUrgencyLayoutOffsets,
  DIE_PIP_SLOTS,
  deriveDecisionPriority,
  descendants,
  deviceCoverage,
  dispatchGuard,
  dryRunDispatch,
  effectiveKind,
  evaluatePermissions,
  extractAlsoTo,
  filterThreads,
  findMatchingWildcard,
  fleetTier,
  formatAlsoToNote,
  formatQuotaObservedAt,
  formatQuotaResetShort,
  isRoutineSystemNotice,
  isStaleQuiet,
  isSystemNoticeThread,
  isThreadRelevantToMe,
  isValidSeatName,
  MAX_SAFE_LINK_LENGTH,
  matchesRuleNameList,
  matchLocalAccountQuota,
  matchLocalAccountRecord,
  nextPriority,
  nextWildcardSeatName,
  normalizeAccountQuota,
  normalizeDecisionInbox,
  normalizeWildcardPools,
  openGates,
  overdueAttentionItems,
  parseInlineTarget,
  parseLinks,
  parseSafeLinkUrl,
  participantsExcludingHub,
  priorityRank,
  quotaLevel,
  recipient,
  relations,
  resolveLineOwner,
  resolveSeatUser,
  rootOf,
  STALE_QUIET_MIN,
  seatAttentionKey,
  sharedResourceGraph,
  shouldNudgeInQuietMode,
  subtreeImpact,
  systemSubjectSeat,
  taskTreeSummary,
  threadAlsoTo,
  threadOrder,
  threadPrimarySeat,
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

function knownCtx(used_percent: number, window_tokens = 200_000): SeatSignals["context"] {
  return {
    state: "known",
    used_percent,
    window_tokens,
    source: "statusline",
    observed_at: "2026-12-24T11:58:00Z",
  };
}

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
        from: person("alice"),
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
          subject: "person.alice",
          from: seat("ios"),
          reply_to: "t",
          kind: "question",
          body: "bundle id",
        }),
        msg({
          id: "ack-root",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.orch",
          from: person("alice"),
          body: "Deploy release",
        }),
        msg({
          id: "ack-prog",
          ts: "2026-01-01T10:00:30Z",
          subject: "person.alice",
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
          from: person("alice"),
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
          from: person("alice"),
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

    // Hard participants exclude hub ("orch") and person ("alice").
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
        { seat: "b", device_name: "dev-desktop", instance: {} },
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
          device_name: "dev-desktop",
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
          signals: { quota_level: "at" },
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
      "Look at https://github.com/fluxvita/batolin/pull/307 and https://gitlab.example.com/example/core/-/merge_requests/19 and https://my.feishu.cn/docx/AbCdEf123456.",
    );
    assert.deepEqual(
      links.map((l) => [l.provider, l.label]),
      [
        ["GitHub", "fluxvita/batolin #307"],
        ["GitLab", "example/core !19"],
        ["Feishu", "Doc AbCdEf123456"],
      ],
    );
  });

  it("enforces spec §4.13 safe link guardrails (https only, <=2048 chars, no userinfo/IP/local/internal, punycode host)", () => {
    // Public HTTPS URLs and punycode IDNs are accepted and normalized to ASCII punycode.
    const idn = parseSafeLinkUrl("https://münchen.de/docs?a=1#sec");
    assert.deepEqual(idn, {
      url: "https://xn--mnchen-3ya.de/docs?a=1#sec",
      host: "xn--mnchen-3ya.de",
    });

    // Exact 2048-char URL passes; 2049-char raw URL or canonical href > 2048 is rejected.
    const base = "https://example.com/";
    assert.ok(
      parseSafeLinkUrl(`${base}${"a".repeat(MAX_SAFE_LINK_LENGTH - base.length)}`) !== null,
    );
    assert.equal(
      parseSafeLinkUrl(`${base}${"a".repeat(MAX_SAFE_LINK_LENGTH - base.length + 1)}`),
      null,
    );
    const idnPrefix = "https://münchen.de/";
    assert.equal(
      parseSafeLinkUrl(`${idnPrefix}${"a".repeat(MAX_SAFE_LINK_LENGTH - idnPrefix.length)}`),
      null,
      "canonical punycode href exceeding 2048 chars must be rejected",
    );

    // Every disallowed scheme, credential form, control char, single-label, IP literal, and local/internal host is rejected.
    const rejected = [
      "http://github.com/fluxvita/batolin",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "ftp://example.com/file",
      "https://user:pass@github.com/a",
      "https://user@github.com/a",
      "https://@github.com/a",
      "https://github.com/a\tb",
      "https://github.com/a\nb",
      "https://github.com/a\u0000b",
      "https://intranet/docs",
      "https://localhost/admin",
      "https://localhost./admin",
      "https://api.localhost/v1",
      "https://api.localhost./v1",
      "https://printer.local/status",
      "https://printer.local./status",
      "https://metadata.internal/token",
      "https://metadata.internal./token",
      "https://127.0.0.1/admin",
      "https://127.0.0.1./admin",
      "https://10.0.0.1/admin",
      "https://192.168.1.1/admin",
      "https://169.254.169.254/latest",
      "https://8.8.8.8/dns",
      "https://2130706433/",
      "https://0x7f000001/",
      "https://0177.0.0.1/",
      "https://127.1/",
      "https://[::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://[2001:db8::1]/",
      "https://.example.com/",
      "https://a..example.com/",
    ];
    for (const bad of rejected) {
      assert.equal(parseSafeLinkUrl(bad), null, `must reject unsafe URL: ${bad}`);
    }

    // parseLinks filters mixed text down to safe public HTTPS links only and survives malformed % sequences.
    const extracted = parseLinks(
      [
        "See http://insecure.example.com/a",
        "https://127.0.0.1/secret",
        "https://printer.local/x",
        "https://user:pass@github.com/a/b",
        "https://münchen.de/docs.",
        "https://xn--mnchen-3ya.de/docs",
        "https://www.figma.com/design/abc/%ZZ-bad-escape",
      ].join(" "),
    );
    assert.deepEqual(
      extracted.map((l) => [l.host, l.url]),
      [
        ["xn--mnchen-3ya.de", "https://xn--mnchen-3ya.de/docs"],
        ["www.figma.com", "https://www.figma.com/design/abc/%ZZ-bad-escape"],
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
          from: person("alice"),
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
    assert.equal(isThreadRelevantToMe(tMine, threads, "alice"), true);
    assert.equal(isThreadRelevantToMe(tBot, threads, "alice"), false);
  });
});

describe("batolin ui: 4D territory canvas & Layer-2 task logic", () => {
  it("groups owned account quota pools and strictly excludes foreign collaborators (§6.2)", () => {
    const now = Date.parse("2026-12-24T12:00:00Z");
    const nearSig: SeatSignals = {
      question: null,
      context: { state: "unknown", reason: "not_read" },
      background: { state: "unknown", reason: "not_read" },
      quota_level: "near",
    };
    const okSig: SeatSignals = {
      question: null,
      context: { state: "unknown", reason: "not_read" },
      background: { state: "unknown", reason: "not_read" },
      quota_level: "ok",
    };
    const atSig: SeatSignals = {
      question: null,
      context: { state: "unknown", reason: "not_read" },
      background: { state: "unknown", reason: "not_read" },
      quota_level: "at",
    };
    const objs = [
      {
        seat: "orch",
        user: "alice",
        host: "claude-code",
        account: "~/.claude-work",
        instance: {},
        signals: nearSig,
      },
      {
        seat: "ios",
        user: "alice",
        host: "claude-code",
        account: "~/.claude-work",
        instance: {},
        signals: okSig,
      },
      {
        seat: "sam-core",
        user: "sam",
        host: "claude-code",
        account: "secret-foreign-acct",
        instance: {},
        signals: atSig,
      },
    ];
    const localAccts: AccountStatus[] = [
      {
        account_ref: "ref_work",
        host: "claude-code",
        account_label: "~/.claude-work",
        config_dir: "~/.claude-work",
        quota: {
          state: "known",
          level: "near",
          source: "statusline",
          observed_at: "2026-12-24T11:55:00Z",
          windows: [{ group: null, name: "five_hour", used_percent: 84, resets_at: null }],
        },
      },
    ];
    const pools = accountQuotaPools(objs, "alice", localAccts as never, now);
    assert.equal(pools.length, 1);
    assert.equal(pools[0]?.label, "~/.claude-work");
    assert.equal(pools[0]?.level, "near");
    assert.equal(pools[0]?.usedPct, 84);
    assert.equal(pools[0]?.observedLabel, formatQuotaObservedAt("2026-12-24T11:55:00Z", now));
    assert.deepEqual(pools[0]?.seats, ["orch", "ios"]);
  });

  it("extracts explicit open gates and computes subtree impact and active flow edges", () => {
    const objs = new Map<string, Record<string, unknown>>([
      ["pm", { seat: "pm", user: "lan:alice", state: "idle", instance: {} }],
      [
        "api",
        {
          seat: "api",
          user: "lan:alice",
          device_name: "dev-desktop",
          state: "working",
          instance: {},
        },
      ],
      [
        "sam-core",
        { seat: "sam-core", user: "lan:sam", device_name: null, state: "working", instance: {} },
      ],
      [
        "bench",
        {
          seat: "bench",
          user: "lan:alice",
          device_name: "linux-box",
          state: "idle",
          instance: {},
        },
      ],
    ]);
    const rules = {
      version: 3,
      star: { hub: "pm" },
      open: [
        {
          from: { match: ["pm"] },
          to: { user: "lan:sam", match: [{ prefix: "sam-" }] },
          deliver: "passive",
        },
      ],
    };
    const gates = openGates(rules, objs.values(), "lan:alice");
    assert.equal(gates.length, 1);
    assert.equal(gates[0]?.maxDeliver, "passive");
    assert.deepEqual(gates[0]?.seats, ["sam-core"]);

    const msgs = [
      msg({
        id: "r1",
        ts: "2026-01-01T10:00:00Z",
        subject: "seat.pm",
        from: person("lan:alice"),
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
        subject: "seat.sam-core",
        from: seat("pm"),
        refs: ["r1"],
        body: "Core",
      }),
    ];
    const threads = buildThreads(msgs, objs);

    const imp = subtreeImpact("r1", threads, objs, "lan:alice");
    assert.deepEqual(imp.foreignSeats, ["sam-core"]);

    const flows = activeFlowEdges(msgs, threads, "r1", objs, "lan:alice", "mac-mini");
    const crossUser = flows.find((f) => f.to === "sam-core");
    assert.equal(crossUser?.boundary, "cross_user");

    const sum = taskTreeSummary("r1", threads, objs);
    assert.ok(sum !== null);
    assert.equal(sum.doneChildren, 1);
  });

  it("adapts 4D territoryLayout across federated blackbox/transparent, scale pool folding, solo, and mesh", () => {
    // 1. Federated team-line: blackbox hides foreign enclosures; transparent reveals them
    const teamObjs = [
      { seat: "pm", user: "lan:alice", device_name: "dev-desktop", state: "idle", instance: {} },
      { seat: "design", user: "lan:alice", state: "idle", instance: {} },
      {
        seat: "sam-core",
        user: "lan:sam",
        device_name: null,
        state: "working",
        instance: {},
        transparent_preview: { device_name: "sam-laptop" },
      },
    ];
    const teamRules = {
      version: 3,
      star: { hub: "pm" },
      open: [
        {
          from: { match: ["pm"] },
          to: { user: "lan:sam", match: [{ prefix: "sam-" }] },
          deliver: "passive",
        },
      ],
    };
    const bb = territoryLayout({
      objects: teamObjs,
      rules: teamRules,
      localDevice: "mac-mini",
      me: "lan:alice",
      width: 1100,
      openGatesList: openGates(teamRules, teamObjs, "lan:alice"),
      collabVisibility: new Map([["lan:sam", "blackbox"]]),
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
      me: "lan:alice",
      width: 1100,
      openGatesList: openGates(teamRules, teamObjs, "lan:alice"),
      collabVisibility: new Map([["lan:sam", "transparent"]]),
    });
    assert.equal(
      tr.enclosures.some((e) => e.isForeign && e.name === "sam-laptop"),
      true,
      "transparent reveals foreign device",
    );

    // 2. Scale multi-device: pools fold >=4 normal wildcard seats while abnormal seat pops out
    const scaleObjs = [
      { seat: "dispatch", user: "alice", state: "idle", instance: {} },
      { seat: "ops", user: "alice", device_name: "linux-box", state: "blocked", instance: {} },
      ...Array.from({ length: 6 }, (_, i) => ({
        seat: `worker-${i + 1}`,
        user: "alice",
        device_name: "linux-box",
        state: i < 4 ? "working" : "idle",
        instance: {},
      })),
    ];
    const sc = territoryLayout({
      objects: scaleObjs,
      rules: { version: 2, star: { hub: "dispatch" } },
      localDevice: "mac-mini",
      me: "alice",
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
      me: "alice",
      width: 900,
    });
    assert.equal(soloLay.zones.length, 0);
    assert.equal(soloLay.enclosures.length, 0);
    assert.equal(soloLay.mode, "star");

    // 3b. Needs-you & >=85% critical seats stay in place on the spatial grid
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
        signals: { context: knownCtx(95) },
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
      me: "alice",
      width: 1100,
    });
    const fNode = attnLay.nodes.find((n) => n.name === "f-p1");
    const eNode = attnLay.nodes.find((n) => n.name === "e-crit");
    const aNode = attnLay.nodes.find((n) => n.name === "a-healthy");
    assert.ok(fNode !== undefined && eNode !== undefined && aNode !== undefined);
    assert.ok(fNode.y > aNode.y, "fixed spatial grid coordinates keep exact home slot in row 2");

    // 4. Mesh: zero fake hub bus (using §4.15 seats[].publish)
    const meshLay = territoryLayout({
      objects: [
        { seat: "alpha", state: "idle", instance: {} },
        { seat: "beta", state: "idle", instance: {} },
      ],
      rules: {
        version: 1,
        seats: [{ match: ["alpha"], publish: { allow: ["seat.beta"] } }],
      },
      localDevice: "mac-mini",
      me: "alice",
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
      me: "alice",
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
      me: "alice",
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
      { seat: "orch", user: "alice", state: "idle", instance: {} },
      { seat: "feishu", state: "connected" },
      { seat: "ui", user: "alice", state: "working", instance: {} },
      { seat: "build", user: "alice", device_name: "linux-box", state: "working", instance: {} },
      { seat: "bench", user: "alice", device_name: "linux-box", state: "idle", instance: {} },
    ];
    const baseMulti = territoryLayout({
      objects: multiObjs,
      rules: { version: 2, star: { hub: "orch" } },
      localDevice: "mac-mini",
      me: "alice",
      width: 1100,
    });
    const draggedMulti = territoryLayout({
      objects: multiObjs,
      rules: { version: 2, star: { hub: "orch" } },
      localDevice: "mac-mini",
      me: "alice",
      width: 1100,
      nodeOffsets: new Map([
        ["encl:alice|linux-box", { dx: 60, dy: 40 }],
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
      ["pm", { seat: "pm", user: "lan:alice", state: "idle", instance: {} }],
      ["api", { seat: "api", user: "lan:alice", state: "working", instance: {} }],
      ["sam-core", { seat: "sam-core", user: "lan:sam", state: "working", instance: {} }],
      ["mia-web", { seat: "mia-web", user: "lan:mia", state: "idle", instance: {} }],
    ]);
    const teamRules = {
      version: 3,
      star: { hub: "pm" },
      open: [
        {
          from: { match: ["pm"] },
          to: { user: "lan:sam", match: [{ prefix: "sam-" }] },
          deliver: "passive",
        },
        {
          from: { match: ["pm"] },
          to: { user: "lan:mia", match: [{ prefix: "mia-" }] },
          deliver: "turn",
        },
      ],
    };

    const pmPerm = evaluatePermissions(teamRules, teamStates, "lan:alice", "pm");
    assert.equal(pmPerm.outgoing.get("api")?.effect, "allow");
    assert.equal(pmPerm.outgoing.get("sam-core")?.maxDeliver, "passive");
    assert.equal(pmPerm.outgoing.get("mia-web")?.maxDeliver, "turn");

    // Dry-run: `turn` against passive-only airlock MUST be denied; `passive` allowed!
    assert.equal(
      dryRunDispatch(teamRules, teamStates, "lan:alice", "pm", "sam-core", "turn").verdict,
      "deny",
    );
    assert.equal(
      dryRunDispatch(teamRules, teamStates, "lan:alice", "pm", "sam-core", "passive").verdict,
      "allow",
    );

    // Cross-user isolation: non-hub `api` cannot reach `sam-core` directly
    const apiPerm = evaluatePermissions(teamRules, teamStates, "lan:alice", "api");
    assert.equal(apiPerm.outgoing.get("sam-core")?.effect, "isolated");

    // §4.15 mesh seats[].publish.deny overrides allow
    const meshStates = new Map<string, Record<string, unknown>>([
      ["beta", { seat: "beta", state: "idle", instance: {} }],
      ["gamma", { seat: "gamma", state: "stopped", instance: null }],
    ]);
    const meshRules = {
      version: 1,
      seats: [{ match: ["beta"], publish: { deny: ["seat.gamma"] } }],
    };
    assert.equal(
      dryRunDispatch(meshRules, meshStates, "lan:alice", "beta", "gamma", "turn").verdict,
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
              user: "alice",
              device_name: "dev-desktop",
              account: "~/.claude-work",
              state: "working",
              instance: {},
              signals: { quota_level: "near" },
            },
          ],
          [
            "build",
            {
              seat: "build",
              user: "alice",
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
              user: "alice",
              device_name: "dev-desktop",
              account: "~/.claude-work",
              state: "idle",
              instance: {},
            },
          ],
          [
            "sam-core",
            {
              seat: "sam-core",
              user: "sam",
              device_name: "sam-laptop",
              account: "sam@work",
              state: "working",
              instance: {},
            },
          ],
        ]),
      },
    ];
    const res = sharedResourceGraph(snaps, "alice-laptop", "alice");
    assert.equal(
      res.devices.some((d) => d.label === "sam-laptop"),
      false,
      "§6.2 excludes collaborator device",
    );
    assert.equal(
      res.quotas.some((q) => q.label === "sam@work"),
      false,
      "§6.2 excludes collaborator account",
    );
    const mac = res.devices.find((d) => d.label === "dev-desktop");
    assert.equal(mac?.lines.length, 2, "dev-desktop shared across my-fleet and team-line");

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
    assert.ok(
      cos.devices.length > 0 && cos.devices.every((d) => d.x + d.w <= cos.bounds.left),
      "places shared devices in a left vertical wing outside the central pebble bay",
    );
    assert.ok(
      cos.quotas.length > 0 && cos.quotas.every((q) => q.x >= cos.bounds.right),
      "places shared account quotas in a right vertical wing outside the central pebble bay",
    );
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
        context: knownCtx(47, 131_072),
        question: {
          kind: "permission",
          tool: "Bash",
          tool_use_id: "call_1",
          text: "pnpm test",
          options: ["allow", "deny"],
        },
      },
    };
    const sampleAdapters = [
      {
        host: "dsh",
        default_capabilities: { push: ["turn", "passive"], take: [], confirms: false },
        account_env: ["DSH_HOME"],
        accounts: "config_dir",
        permission_modes: ["read-only", "workspace-write", "danger-full-access"],
        skip_permission_modes: ["danger-full-access"],
        session_permission_modes: ["read-only"],
        default_permission_mode: "workspace-write",
        default_account: "explicit",
        open_command: null,
        attach_command: null,
        transcript: true,
      },
      {
        host: "codex",
        default_capabilities: { push: ["turn", "passive"], take: [], confirms: false },
        account_env: ["CODEX_HOME"],
        accounts: "config_dir",
        permission_modes: ["read-only", "workspace-write", "danger-full-access"],
        skip_permission_modes: ["danger-full-access"],
        session_permission_modes: ["read-only"],
        default_permission_mode: "read-only",
        default_account: "explicit",
        open_command: null,
        attach_command: null,
        transcript: true,
      },
      {
        host: "acp-custom",
        default_capabilities: { push: ["turn"], take: [], confirms: false },
        account_env: ["ACP_HOME"],
        accounts: "config_dir",
        permission_modes: ["read-only"],
        skip_permission_modes: [],
        session_permission_modes: ["read-only"],
        default_permission_mode: null,
        open_command: null,
        attach_command: null,
        transcript: false,
      },
    ];
    assert.equal(hostIconName("dsh"), "dsh");
    assert.equal(hostIconName("codex"), "codex");
    assert.equal(hostIconName("mystery-host"), "server");
    assert.deepEqual(hostCapabilities(dshSeat, sampleAdapters), {
      host: "dsh",
      canAttach: false,
      canOpen: false,
      canSteerNow: false,
      supportsTranscript: true,
      defaultAccountExplicit: true,
      singleAccount: false,
      permissionModes: ["read-only", "workspace-write", "danger-full-access"],
      skipPermissionModes: ["danger-full-access"],
      sessionPermissionModes: ["read-only"],
      defaultPermissionMode: "workspace-write",
    });
    assert.deepEqual(
      hostCapabilities(
        {
          seat: "codex-worker",
          host: "codex",
          state: "working",
          instance: "1.1",
          attach: null,
          open: null,
        },
        sampleAdapters,
      ),
      {
        host: "codex",
        canAttach: false,
        canOpen: false,
        canSteerNow: false,
        supportsTranscript: true,
        defaultAccountExplicit: true,
        singleAccount: false,
        permissionModes: ["read-only", "workspace-write", "danger-full-access"],
        skipPermissionModes: ["danger-full-access"],
        sessionPermissionModes: ["read-only"],
        defaultPermissionMode: "read-only",
      },
    );
    assert.equal(
      hostCapabilities(
        { seat: "acp-1", host: "acp-custom", state: "idle", instance: "1.2" },
        sampleAdapters,
      ).supportsTranscript,
      false,
    );
    assert.equal(
      hostCapabilities({
        seat: "mystery-1",
        host: "mystery-host",
        state: "idle",
        instance: "1.3",
        attach: { argv: ["mystery", "attach", "123"], env: {} },
        open: { argv: ["mystery", "open", "123"], env: {} },
        capabilities: { push: ["now", "turn"], take: [], confirms: true },
      }).canAttach,
      true,
    );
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

    const items = attentionItems(new Map([["dsh-qa", dshSeat]]), new Map(), "alice-laptop");
    assert.equal(items.length, 1);
    assert.equal(items[0]?.badge, "Approval · Bash");
    assert.ok(items[0]?.detail.includes("[Bash] pnpm test"));
  });

  it("normalizes 0036 transcript entries including #388 unknown markers, truncated flag, and role-aware length caps", () => {
    const longTool = "x".repeat(2500);
    const longReply = "y".repeat(16_384);
    const entries = normalizeTranscript([
      { at: "2026-12-19T10:00:00Z", kind: "batolin", text: "batch 1" },
      { at: "2026-12-19T10:00:05Z", kind: "tool_call", tool: "shell_exec", text: longTool },
      { at: "2026-12-19T10:00:06Z", kind: "assistant", text: longReply },
      { at: "2026-12-19T10:00:06Z", kind: "assistant", text: "cut batch", truncated: true },
      { at: "2026-12-19T10:00:07Z", kind: "internal_noise", text: "skipped" },
    ]);
    assert.equal(entries.length, 5);
    assert.equal(entries[0]?.kind, "batolin");
    assert.equal(entries[0]?.truncated, undefined);
    assert.equal(entries[1]?.tool, "shell_exec");
    assert.equal(entries[1]?.text.length, 2048);
    assert.ok(entries[1]?.text.endsWith("…"));
    assert.equal(entries[1]?.truncated, true);
    assert.equal(entries[2]?.kind, "assistant");
    assert.equal(entries[2]?.text.length, 16_384);
    assert.equal(entries[2]?.truncated, undefined);
    assert.equal("phase" in (entries[2] ?? {}), false, "protocol entries do not carry phase");
    assert.equal(entries[3]?.truncated, true);
    assert.equal(entries[4]?.kind, "unknown");
  });

  it("formats same-day transcript timestamps as HH:MM:SS and cross-day timestamps with YYYY-MM-DD", () => {
    const now = new Date(2026, 11, 24, 15, 30, 0);
    const sameDay = new Date(2026, 11, 24, 9, 5, 7).toISOString();
    const prevDay = new Date(2026, 11, 23, 21, 14, 3).toISOString();
    assert.equal(formatTranscriptTime(sameDay, now), "09:05:07");
    assert.equal(formatTranscriptTime(prevDay, now), "2026-12-23 21:14:03");
  });

  it("groups 0036 transcript turns: keeps unknown gaps inline, counts messages and tools, and promotes substantive mid-turn answers before brief closings", () => {
    const substantiveAnswer =
      "Found the token refresh loop bug in auth.ts: expired refresh tokens retried synchronously without backoff. Patched retry state and verified all 14 unit tests pass.";
    const entries = normalizeTranscript([
      { at: "2026-12-24T10:00:00Z", kind: "user", text: "Fix the auth loop and verify." },
      { at: "2026-12-24T10:00:02Z", kind: "assistant", text: "Checking auth.ts first." },
      { at: "2026-12-24T10:00:03Z", kind: "tool_call", tool: "read_file", text: "auth.ts" },
      { at: "2026-12-24T10:00:04Z", kind: "tool_result", tool: "read_file", text: "ok" },
      { at: "2026-12-24T10:00:05Z", kind: "unknown", text: "Skipped 1 host frame" },
      { at: "2026-12-24T10:00:08Z", kind: "assistant", text: substantiveAnswer },
      { at: "2026-12-24T10:00:09Z", kind: "tool_call", tool: "run_command", text: "git status" },
      { at: "2026-12-24T10:00:10Z", kind: "tool_result", tool: "run_command", text: "clean" },
      { at: "2026-12-24T10:00:12Z", kind: "assistant", text: "Done." },
    ]);

    const turns = groupTranscriptTurns(entries, { isWorking: false });
    assert.equal(turns.length, 1);
    const t0 = turns[0];
    assert.ok(t0 !== undefined);
    assert.equal(t0.prompt?.text, "Fix the auth loop and verify.");
    assert.equal(t0.finalReply?.text, "Done.");
    assert.equal(
      t0.promotedReply?.text,
      substantiveAnswer,
      "real answer before trailing tool + 'Done.' must surface visibly",
    );
    assert.equal(t0.gaps.length, 1, "unknown gap marker stays outside folds");
    assert.deepEqual(
      t0.segments.map((s) => s.type),
      ["fold", "gap", "promoted", "fold", "final"],
      "segments preserve exact chronological placement of gaps and promoted replies",
    );
    const firstFold = t0.segments[0];
    assert.ok(firstFold?.type === "fold");
    assert.equal(firstFold.messageCount, 1);
    assert.equal(firstFold.toolCount, 1);
    assert.deepEqual(firstFold.toolNames, ["read_file"]);
    const secondFold = t0.segments[3];
    assert.ok(secondFold?.type === "fold");
    assert.equal(secondFold.messageCount, 0);
    assert.equal(secondFold.toolCount, 1);
    assert.deepEqual(secondFold.toolNames, ["run_command"]);
    assert.equal(t0.active, false);

    // While the last turn is still running, a trailing assistant reply after the last tool
    // surfaces visibly below the live Working fold (earlier steps stay folded, gap stays inline,
    // and retroactive mid-turn promotion waits until the turn stops working).
    const liveTurns = groupTranscriptTurns(entries, { isWorking: true });
    assert.equal(liveTurns[0]?.finalReply?.text, "Done.");
    assert.equal(liveTurns[0]?.promotedReply, null);
    assert.equal(liveTurns[0]?.active, true);
    assert.deepEqual(
      liveTurns[0]?.segments.map((s) => s.type),
      ["fold", "gap", "fold", "final"],
    );
    const liveTailFold = liveTurns[0]?.segments[2];
    assert.ok(liveTailFold?.type === "fold");
    assert.equal(liveTailFold.active, true);
    assert.equal(liveTailFold.messageCount, 1);
    assert.equal(liveTailFold.toolCount, 1);

    // When a tool call/result is still the newest activity on a working turn, everything stays
    // folded under Working with no surfaced final reply yet.
    const midToolTurns = groupTranscriptTurns(entries.slice(0, -1), { isWorking: true });
    assert.equal(midToolTurns[0]?.finalReply, null);
    assert.equal(midToolTurns[0]?.promotedReply, null);
    assert.equal(midToolTurns[0]?.active, true);
    assert.deepEqual(
      midToolTurns[0]?.segments.map((s) => s.type),
      ["fold", "gap", "fold"],
    );
    const midToolTailFold = midToolTurns[0]?.segments[2];
    assert.ok(midToolTailFold?.type === "fold");
    assert.equal(midToolTailFold.active, true);
    assert.equal(midToolTailFold.messageCount, 1);
    assert.equal(midToolTailFold.toolCount, 1);
  });

  it("surfaces the latest assistant reply while a seat remains working (background task, step-free reply, trailing tool, and pending ask_question)", () => {
    // 1. Seat stays working (e.g. background listener) after 12 tool calls + final reply
    const bgRaw: Array<Record<string, unknown>> = [
      { at: "2026-12-31T03:00:00Z", kind: "user", text: "Check inbox and report status." },
    ];
    for (let i = 0; i < 12; i++) {
      bgRaw.push(
        {
          at: `2026-12-31T03:00:${String(i * 2 + 1).padStart(2, "0")}Z`,
          kind: "tool_call",
          tool: "run_command",
          text: `step-${i}`,
        },
        {
          at: `2026-12-31T03:00:${String(i * 2 + 2).padStart(2, "0")}Z`,
          kind: "tool_result",
          tool: "run_command",
          text: "ok",
        },
      );
    }
    bgRaw.push({
      at: "2026-12-31T03:00:40Z",
      kind: "assistant",
      text: "Checked all 12 items; waiting on background inbox watcher.",
    });
    const bgTurns = groupTranscriptTurns(normalizeTranscript(bgRaw), { isWorking: true });
    assert.equal(bgTurns.length, 1);
    assert.equal(bgTurns[0]?.active, true);
    assert.equal(
      bgTurns[0]?.finalReply?.text,
      "Checked all 12 items; waiting on background inbox watcher.",
    );
    assert.deepEqual(
      bgTurns[0]?.segments.map((s) => s.type),
      ["fold", "final"],
    );
    const bgFold = bgTurns[0]?.segments[0];
    assert.ok(bgFold?.type === "fold");
    assert.equal(bgFold.active, true);
    assert.equal(bgFold.messageCount, 0);
    assert.equal(bgFold.toolCount, 12);

    // 2. Step-free working reply: emits an empty live Working indicator above the visible reply
    const stepFree = normalizeTranscript([
      { at: "2026-12-31T03:05:00Z", kind: "user", text: "Ping" },
      { at: "2026-12-31T03:05:02Z", kind: "assistant", text: "Pong — still listening." },
    ]);
    const stepFreeTurns = groupTranscriptTurns(stepFree, { isWorking: true });
    assert.equal(stepFreeTurns.length, 1);
    assert.equal(stepFreeTurns[0]?.active, true);
    assert.equal(stepFreeTurns[0]?.finalReply?.text, "Pong — still listening.");
    assert.deepEqual(
      stepFreeTurns[0]?.segments.map((s) => s.type),
      ["fold", "final"],
    );
    const emptyFold = stepFreeTurns[0]?.segments[0];
    assert.ok(emptyFold?.type === "fold");
    assert.equal(emptyFold.active, true);
    assert.equal(emptyFold.steps.length, 0);
    assert.equal(emptyFold.messageCount, 0);
    assert.equal(emptyFold.toolCount, 0);

    // 3. When a new tool call starts after an earlier assistant message, everything folds back in
    const activeTool = normalizeTranscript([
      { at: "2026-12-31T03:06:00Z", kind: "user", text: "Run checks" },
      { at: "2026-12-31T03:06:01Z", kind: "assistant", text: "Starting lint and build now." },
      { at: "2026-12-31T03:06:02Z", kind: "tool_call", tool: "run_command", text: "pnpm lint" },
    ]);
    const activeToolTurns = groupTranscriptTurns(activeTool, { isWorking: true });
    assert.equal(activeToolTurns[0]?.finalReply, null);
    assert.equal(activeToolTurns[0]?.active, true);
    assert.deepEqual(
      activeToolTurns[0]?.segments.map((s) => s.type),
      ["fold"],
    );
    const activeToolFold = activeToolTurns[0]?.segments[0];
    assert.ok(activeToolFold?.type === "fold");
    assert.equal(activeToolFold.active, true);
    assert.equal(activeToolFold.messageCount, 1);
    assert.equal(activeToolFold.toolCount, 1);

    // 4. Pending ask_question followed by an assistant note while working does not add a live Working fold
    const pendingAsk = normalizeTranscript([
      { at: "2026-12-31T03:07:00Z", kind: "user", text: "Deploy" },
      {
        at: "2026-12-31T03:07:01Z",
        kind: "tool_call",
        tool: "ask_question",
        text: JSON.stringify({
          questions: [{ question: "Target environment?", options: ["staging", "prod"] }],
        }),
      },
      { at: "2026-12-31T03:07:02Z", kind: "assistant", text: "Pick a target to continue." },
    ]);
    const pendingAskTurns = groupTranscriptTurns(pendingAsk, { isWorking: true });
    assert.equal(pendingAskTurns[0]?.finalReply?.text, "Pick a target to continue.");
    assert.deepEqual(
      pendingAskTurns[0]?.segments.map((s) => s.type),
      ["ask_question", "final"],
    );
  });

  it("keeps intermediate assistant paragraphs folded when the turn already has a substantive final reply", () => {
    const midUpdate =
      "Investigated the drawer header styles and noticed that the tab counter badge was wrapping inside the compact pill container.";
    const fullFinal =
      "Updated the seat drawer header tabs and close button layout: locked tab labels to a single line, pinned the close button to the right edge, and verified no clipping across narrow and wide viewports.";
    const entries = normalizeTranscript([
      { at: "2026-12-28T09:00:00Z", kind: "user", text: "Fix the drawer header." },
      { at: "2026-12-28T09:00:02Z", kind: "assistant", text: midUpdate },
      { at: "2026-12-28T09:00:03Z", kind: "tool_call", tool: "edit_file", text: "app.css" },
      { at: "2026-12-28T09:00:04Z", kind: "tool_result", tool: "edit_file", text: "ok" },
      { at: "2026-12-28T09:00:08Z", kind: "assistant", text: fullFinal },
    ]);
    const turns = groupTranscriptTurns(entries, { isWorking: false });
    assert.equal(turns.length, 1);
    const t0 = turns[0];
    assert.ok(t0 !== undefined);
    assert.equal(
      t0.promotedReply,
      null,
      "substantive final reply must not also promote mid-turn narration",
    );
    assert.equal(t0.finalReply?.text, fullFinal);
    assert.deepEqual(
      t0.segments.map((s) => s.type),
      ["fold", "final"],
    );
    const fold = t0.segments[0];
    assert.ok(fold?.type === "fold");
    assert.equal(fold.messageCount, 1);
    assert.equal(fold.toolCount, 1);
  });

  it("extracts ask_question payloads outside folds, requires explicit matching tool_result for Answered, and marks earlier unseen results unanswered", () => {
    assert.equal(isAskQuestionTool("ask_question"), true);
    assert.equal(isAskQuestionTool("default_api:ask_question"), true);
    assert.equal(isAskQuestionTool("AskUserQuestion"), true);
    assert.equal(isAskQuestionTool("read_file"), false);

    const agPayload = JSON.stringify({
      questions: [
        {
          question: "Which rollout strategy should we use?",
          options: ["(Recommended) Canary 10% first", "Immediate 100% rollout"],
          is_multi_select: false,
        },
      ],
    });
    const parsedAg = parseAskQuestionPayload(agPayload);
    assert.ok(parsedAg !== null);
    assert.equal(parsedAg.length, 1);
    assert.equal(parsedAg[0]?.options[0]?.label, "Canary 10% first");
    assert.equal(parsedAg[0]?.options[0]?.recommended, true);

    const ccPayload = JSON.stringify({
      questions: [
        {
          header: "Verification",
          question: "Which gates should run before push?",
          multiSelect: true,
          options: [
            { label: "Unit tests", description: "Fast Node test runner" },
            { label: "Chromium E2E (Recommended)", description: "Full CDP visual check" },
          ],
        },
      ],
    });
    const parsedCc = parseAskQuestionPayload(ccPayload);
    assert.ok(parsedCc !== null);
    assert.equal(parsedCc[0]?.header, "Verification");
    assert.equal(parsedCc[0]?.multiSelect, true);
    assert.equal(parsedCc[0]?.options[1]?.recommended, true);

    // 1. A tool_result WITHOUT a tool name must NEVER be matched as an ask_question answer.
    const unnamedResultEntries = normalizeTranscript([
      { at: "2026-12-28T09:10:00Z", kind: "user", text: "Prepare release." },
      { at: "2026-12-28T09:10:01Z", kind: "tool_call", tool: "read_file", text: "package.json" },
      { at: "2026-12-28T09:10:02Z", kind: "tool_result", tool: "read_file", text: "ok" },
      { at: "2026-12-28T09:10:04Z", kind: "tool_call", tool: "ask_question", text: agPayload },
      { at: "2026-12-28T09:10:05Z", kind: "tool_result", text: "unrelated unnamed tool output" },
    ]);
    const liveTurns = groupTranscriptTurns(unnamedResultEntries, { isWorking: true });
    const askSeg = liveTurns[0]?.segments[1];
    assert.ok(askSeg?.type === "ask_question");
    assert.equal(
      askSeg.status,
      "pending",
      "unnamed tool_result must not mark ask_question answered",
    );
    assert.equal(askSeg.answered, false);
    assert.equal(askSeg.answerText, null);

    // 2. An earlier turn with no matching tool_result is marked "unanswered", NOT "answered".
    const earlierUnanswered = normalizeTranscript([
      { at: "2026-12-28T09:00:00Z", kind: "user", text: "Turn 1" },
      { at: "2026-12-28T09:00:02Z", kind: "tool_call", tool: "ask_question", text: agPayload },
      { at: "2026-12-28T09:00:03Z", kind: "tool_result", text: "stdout from another tool" },
      { at: "2026-12-28T09:05:00Z", kind: "user", text: "Turn 2" },
      { at: "2026-12-28T09:05:02Z", kind: "assistant", text: "Moved on." },
    ]);
    const multiTurns = groupTranscriptTurns(earlierUnanswered, { isWorking: false });
    const t0Ask = multiTurns[0]?.askQuestions[0];
    assert.ok(t0Ask !== undefined);
    assert.equal(t0Ask.status, "unanswered");
    assert.equal(t0Ask.answered, false);
    assert.equal(t0Ask.answerText, null);

    // 3. Only a tool_result naming the question tool marks status = "answered" with answerText.
    const answeredEntries = normalizeTranscript([
      { at: "2026-12-28T09:10:00Z", kind: "user", text: "Prepare release." },
      { at: "2026-12-28T09:10:04Z", kind: "tool_call", tool: "ask_question", text: agPayload },
      {
        at: "2026-12-28T09:10:30Z",
        kind: "tool_result",
        tool: "ask_question",
        text: "Canary 10% first",
      },
      {
        at: "2026-12-28T09:10:35Z",
        kind: "assistant",
        text: "Proceeding with 10% canary rollout.",
      },
    ]);
    const doneTurns = groupTranscriptTurns(answeredEntries, { isWorking: false });
    const doneAsk = doneTurns[0]?.askQuestions[0];
    assert.ok(doneAsk !== undefined);
    assert.equal(doneAsk.status, "answered");
    assert.equal(doneAsk.answered, true);
    assert.equal(doneAsk.answerText, "Canary 10% first");
  });

  // Fails if the page's list shows a proposal's kind and id where it was told what it does; or
  // nothing where it was not told.
  it("a proposal is listed by what it does; by its kind where that is not known", () => {
    const of = { created: 1_000, expires_at: 9_000, may_confirm: true, kind: "line.create" };
    const { proposals } = normalizeDecisionInbox(
      {
        proposals: [
          { ...of, proposal_id: "a".repeat(22), title: 'Put the line "team" on the hub' },
          { ...of, proposal_id: "b".repeat(22), created: 2_000 },
        ],
      },
      5_000,
    );
    assert.deepEqual(
      proposals.map((p) => p.title),
      ['Put the line "team" on the hub', "line.create (bbbbbbbb)"],
    );
  });

  it("normalizes and prioritizes 0034 decision inbox list entries (confirmable + soonest expires_at first, no unshown details)", () => {
    const now = Date.parse("2026-12-19T10:05:00Z");
    const inbox = normalizeDecisionInbox(
      {
        rev: 3,
        proposals: [
          {
            proposal_id: "p_other",
            kind: "line.rules",
            created: "2026-12-19T10:01:00Z",
            expires_at: "2026-12-19T10:30:00Z",
            may_confirm: false,
          },
          {
            proposal_id: "p_later",
            kind: "line.rules",
            created: "2026-12-19T10:00:00Z",
            expires_at: "2026-12-19T10:40:00Z",
            may_confirm: true,
          },
          {
            proposal_id: "p_soonest",
            kind: "hub.handover",
            created: "2026-12-19T10:02:00Z",
            expires_at: "2026-12-19T10:15:00Z",
            may_confirm: true,
          },
        ],
        joins: [
          {
            index: 2,
            device_name: "alice-air",
            address: "192.168.1.48",
            created: "2026-12-19T10:02:00Z",
            rejoin: false,
          },
        ],
      },
      now,
    );
    assert.equal(inbox.rev, 3);
    assert.deepEqual(
      inbox.proposals.map((p) => p.proposal_id),
      ["p_soonest", "p_later", "p_other"],
    );
    assert.equal(inbox.joins.length, 1);
    assert.equal(inbox.joins[0]?.device_name, "alice-air");
    assert.equal(inbox.joins[0]?.index, 2);
  });
});

describe("batolin ui: priority P0/P1/P2, context health, multi-option decisions & quiet mode", () => {
  it("grades SeatSignals context into 3 honest health tiers and returns null when unreported", () => {
    assert.equal(contextHealth({ seat: "a", instance: {} }), null);
    assert.deepEqual(contextHealth({ signals: { context: knownCtx(47) } }), {
      pct: 47,
      ratio: 0.47,
      tier: "healthy",
      label: "healthy",
    });
    assert.deepEqual(contextHealth({ signals: { context: knownCtx(71) } }), {
      pct: 71,
      ratio: 0.71,
      tier: "warm",
      label: "warm",
    });
    assert.deepEqual(contextHealth({ signals: { context: knownCtx(86) } }), {
      pct: 86,
      ratio: 0.86,
      tier: "critical",
      label: "critical",
    });
  });

  it("normalizes high-context multi-option approval payloads directly onto 0038 signals.question", () => {
    const migratedSeat = {
      seat: "ui-ux",
      host: "antigravity",
      state: "blocked",
      instance: { pid: 901 },
      signals: {
        context: knownCtx(84),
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
      "alice-laptop",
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
    device_name: "alice-laptop",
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
    remote_wildcard_seats: [{ line: "my-fleet", prefix: "gpu-" }],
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

describe("batolin ui: collab archive search & urgency smart sort", () => {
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
        obj: { seat: "idle-a", state: "idle", signals: { context: knownCtx(20) } },
      },
      {
        name: "heavy-b",
        x: 320,
        y: 180,
        w: 160,
        h: 52,
        obj: { seat: "heavy-b", state: "idle", signals: { context: knownCtx(90) } },
      },
      {
        name: "blocked-c",
        x: 320,
        y: 280,
        w: 160,
        h: 52,
        obj: { seat: "blocked-c", state: "blocked", signals: { context: knownCtx(50) } },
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
      badge: "Needs answer",
      title: "ui-ux",
      detail: "440 处冲突",
      where: "mac",
      actionLabel: "Decide",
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

  it("manages snooze expiry and audit history ring buffer", () => {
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
        kind: "gov",
        line: "my-fleet",
        seat: `s-${i}`,
        summary: `opt ${i}`,
        ts: t0 + i * 1000,
      });
    }
    assert.equal(hist.length, 60, "history capped at 60 entries");
    assert.equal(hist[0]?.seat, "s-64", "newest entry first");
    assert.match(formatHistoryTime(t0), /^\d{2}:\d{2}:\d{2}$/);
  });

  it("extracts distinct human session_name via seatTitle while ignoring defaults", () => {
    assert.equal(seatTitle({ seat: "ui-ux", session_name: "UI · 控制台" }), "UI · 控制台");
    assert.equal(seatTitle({ seat: "router", session_name: "总控调度" }, "router"), "总控调度");
    assert.equal(seatTitle({ seat: "dev", session_name: "dev" }, "dev"), null);
    assert.equal(seatTitle({ seat: "dev", session_name: "default:dev" }, "dev"), null);
    assert.equal(seatTitle({ seat: "dev", session_name: null }, "dev"), null);
    assert.equal(seatTitle({ seat: "dev", session_name: "   " }, "dev"), null);
    assert.equal(seatTitle(undefined, "dev"), null);
    assert.equal(
      seatTitle({ seat: "dev", session_name: "abc\u202edef\u0007" }, "dev"),
      "abc⟨U+202E⟩def␇",
    );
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
          signals: { context: knownCtx(27) },
        },
      ],
      [
        "growth",
        {
          seat: "growth",
          session_name: "增长与官网",
          state: "working",
          instance: {},
          signals: { context: knownCtx(99) },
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
          session_name: "Example 0.6.0 OSS",
          session_id: "11387a25-b7ad-4475-a010-ced33db37cde",
          state: "working",
          instance: {},
          signals: { context: knownCtx(49) },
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
    assert.equal(uuidKnown.targetTitle, "Example 0.6.0 OSS");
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
    assert.equal(uuidUnknown.targetTitle, "session deadbeef");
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
    assert.equal(items[0]?.badge, "IDE question");
    assert.equal(items[0]?.actionLabel, "Answer in IDE");
    assert.equal(items[0]?.actionType, "attach");
    assert.equal(items[0]?.detail.startsWith("[ask_question]"), false);
    assert.ok(items[0]?.detail.includes("共 3 题"));
  });

  it("lays out Star-Island constellation ghost slot", () => {
    const objs = [
      { seat: "router", state: "idle", instance: {} },
      { seat: "growth", state: "working", instance: {} },
      { seat: "social", state: "blocked", instance: {} },
      { seat: "ui-ux", state: "idle", instance: {} },
      { seat: "qa", state: "idle", instance: {} },
    ];
    const cos = constellationLayout({
      width: 1100,
      showAddGhost: true,
      islands: [
        {
          line: "my-fleet",
          displayName: "My Fleet",
          color: "sky",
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
          waiting_for: "[P1 !702] Ready to open review?",
          signals: {
            question: {
              kind: "question",
              priority: "P1",
              approval_id: "apr_702_review",
              title: "[P1 !702] Ready to open review?",
              text: "[P1 !702] Ready to open review?",
              options: [{ id: "approve", label: "Approve and open review", recommended: true }],
            },
          },
        },
      ],
    ]);

    const messages = [
      msg({
        id: "dsp_root_175",
        ts: "2026-12-23T02:15:02.007Z",
        subject: "seat.router",
        from: source("github"),
        origin: "external",
        body: "[acme/app#1311] Rebase branch onto main",
      }),
      msg({
        id: "dsp_hand_175",
        ts: "2026-12-23T02:15:02.007Z",
        subject: "seat.ui-ux",
        from: seat("router"),
        origin: "session",
        refs: ["dsp_root_175"],
        body: "[acme/app#1311] Rebase onto latest main and verify contract tests",
      }),
      msg({
        id: "q_apr_702_review",
        ts: "2026-12-23T02:15:02.050Z",
        subject: "person.alice",
        from: seat("ui-ux"),
        origin: "session",
        kind: "question",
        body: "[P1] !702 CI green, ready to open review?",
      }),
    ];

    const threads = buildThreads(messages, states);
    assert.equal(
      threads.get("dsp_hand_175")?.status,
      "quiet",
      "ordinary dispatch must not be blamed as needs_you when seat has its own question thread",
    );
    assert.equal(threads.get("q_apr_702_review")?.status, "needs_you");
    assert.equal(threads.get("q_apr_702_review")?.needsSource, "message");

    const items = attentionItems(states, threads, "mac-mini");
    assert.equal(
      items.length,
      1,
      "must emit exactly 1 decision card, never a duplicate dispatch card",
    );
    assert.equal(items[0]?.kind, "question");
    assert.equal(items[0]?.seat, "ui-ux");
    assert.equal(items[0]?.threadId, "q_apr_702_review");

    // Even when a newer dispatch arrives AFTER the approval while ui-ux is still blocked,
    // the approval thread stays covered and total decisions remain 1.
    const threadsWithNewerDispatch = buildThreads(
      [
        ...messages,
        msg({
          id: "dsp_hand_176",
          ts: "2026-12-23T02:15:10.000Z",
          subject: "seat.ui-ux",
          from: seat("router"),
          origin: "session",
          body: "Next queued task",
        }),
      ],
      states,
    );
    const itemsAfterNewerDispatch = attentionItems(states, threadsWithNewerDispatch, "mac-mini");
    assert.equal(itemsAfterNewerDispatch.length, 1);
    assert.equal(itemsAfterNewerDispatch[0]?.kind, "question");
    assert.equal(itemsAfterNewerDispatch[0]?.threadId, "q_apr_702_review");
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
          subject: "person.alice",
          from: seat("ops"),
          origin: "session",
          kind: "question",
          body: "Should we prune old container images too?",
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

  it("computes bounded Power-Voronoi pebbles, quadratic fillets, adaptive orbit exposure, persisted layout, and damped physics auto-sleep", () => {
    // 1. Seat count -> smooth base radius mapping
    assert.equal(pebbleRadiusForSeats(0), 52);
    const r5 = pebbleRadiusForSeats(5);
    const r14 = pebbleRadiusForSeats(14);
    assert.ok(r5 >= 66 && r5 <= 72, `5-seat radius ≈ 68 (got ${r5})`);
    assert.ok(r14 >= 89 && r14 <= 95, `14-seat radius ≈ 92 (got ${r14})`);
    assert.ok(pebbleRadiusForSeats(40) <= 104);

    // 2. Power-Voronoi clipping with gap=10 & clamp protection (14-seat island never engulfs 0-seat pebble)
    const bounds = { left: 20, right: 1100, top: 20, bottom: 420 };
    const pair = [
      { x: 400, y: 200, r: r14 },
      { x: 525, y: 200, r: 52 },
    ];
    const polyBig = computePowerVoronoiPebble(0, pair, bounds);
    const polySmall = computePowerVoronoiPebble(1, pair, bounds);
    assert.ok(polyBig.length >= 6);
    assert.ok(polySmall.length >= 6);
    const maxBigX = Math.max(...polyBig.map((p) => p.x));
    const minSmallX = Math.min(...polySmall.map((p) => p.x));
    assert.ok(
      minSmallX - maxBigX >= SOFT_COSMOS_CONFIG.GAP - 1,
      `water channel gap >= 10px (got ${(minSmallX - maxBigX).toFixed(2)})`,
    );
    const smallSpanX = Math.max(...polySmall.map((p) => p.x)) - minSmallX;
    assert.ok(smallSpanX >= 52 * 1.2, `small island protected from engulfment (${smallSpanX})`);

    // 3. Quadratic Bézier filleting generates smooth closed SVG path
    const d = polygonToFilletedPath(polyBig);
    assert.ok(d.startsWith("M ") && d.includes(" Q ") && d.endsWith(" Z"));

    // 4. Adaptive coastline exposure grading: isolated (open) -> 2-side pinched (semi) -> 4-side surrounded (enclosed)
    const solo = analyzeCoastlineExposure(0, [{ x: 500, y: 210, r: 72 }], bounds);
    assert.equal(solo.mode, "open");
    assert.equal(solo.maxFreeDeg, 360);

    const pinched = analyzeCoastlineExposure(
      0,
      [
        { x: 500, y: 210, r: 72 },
        { x: 382, y: 210, r: 64 },
        { x: 618, y: 210, r: 64 },
      ],
      bounds,
    );
    assert.equal(
      pinched.mode,
      "semi",
      `expected semi, got ${pinched.mode} (${pinched.maxFreeDeg}°)`,
    );
    assert.ok(pinched.maxFreeDeg >= 45 && pinched.maxFreeDeg <= 130);

    const enclosed = analyzeCoastlineExposure(
      0,
      [
        { x: 500, y: 210, r: 72 },
        { x: 404, y: 120, r: 66 },
        { x: 596, y: 120, r: 66 },
        { x: 404, y: 300, r: 66 },
        { x: 596, y: 300, r: 66 },
      ],
      bounds,
    );
    assert.equal(
      enclosed.mode,
      "enclosed",
      `expected enclosed, got ${enclosed.mode} (${enclosed.maxFreeDeg}°)`,
    );
    assert.ok(enclosed.maxFreeDeg < 45);

    // 5. Spring-damped physics: dragged stays pinned, overlapping neighbor repels, converges & auto-sleeps
    const sim = [
      { x: 500, y: 200, vx: 0, vy: 0, r: 80 },
      { x: 560, y: 200, vx: 0, vy: 0, r: 60 },
    ];
    stepSoftCosmosPhysics(sim, 1 / 60, { x: 530, y: 200 }, bounds, { draggedIdx: 0 });
    assert.equal(sim[0]?.x, 500, "dragged node receives zero physics force");
    assert.ok((sim[1]?.x ?? 0) > 560, "overlapping neighbor repels outward");

    let settled = false;
    for (let step = 0; step < 300; step++) {
      const res = stepSoftCosmosPhysics(sim, 1 / 60, { x: 530, y: 200 }, bounds);
      if (res.settled) {
        settled = true;
        break;
      }
    }
    assert.equal(settled, true, "soft-body physics converges and auto-sleeps");
    assert.equal(sim[0]?.vx, 0);
    assert.equal(sim[1]?.vy, 0);

    // 6. constellationLayout restores persisted island and draggable resource card positions
    const saved = new Map([
      ["alpha", { x: 310, y: 185 }],
      ["res:dev:mac", { x: 240, y: 360 }],
    ]);
    const restored = constellationLayout({
      width: 1200,
      height: 600,
      islands: [
        {
          line: "alpha",
          mode: "star",
          team: false,
          hubName: "hub",
          seats: [{ seat: "hub", state: "idle" }],
          workingCount: 0,
          blockedCount: 0,
          waitCount: 0,
          doneTasks: 0,
          totalTasks: 0,
        },
      ],
      devices: [
        {
          id: "dev:mac",
          kind: "device",
          label: "mac-studio",
          sub: "LOCAL",
          level: "ok",
          local: true,
          contended: false,
          totalSeats: 1,
          lines: [{ line: "alpha", seats: 1, working: 0, blocked: 0 }],
        },
      ],
      quotas: [],
      savedPositions: saved,
    });
    assert.equal(restored.islands[0]?.cx, 310);
    assert.equal(restored.islands[0]?.cy, 185);
    assert.equal(restored.devices[0]?.x, 240);
    assert.equal(restored.devices[0]?.y, 360);

    // 7. Crowded 20- and 40-line layouts settle cleanly (and elapsedSec caps non-drag physics <= 3s)
    for (const [w, h, count] of [
      [960, 480, 20],
      [960, 480, 40],
      [1440, 800, 40],
    ] as const) {
      const crowdedIslands = Array.from({ length: count }, (_, idx) => ({
        line: `line-${idx}`,
        mode: "star" as const,
        team: false,
        hubName: "hub",
        seats: Array.from({ length: (idx % 5) + 1 }, (_, j) => ({
          seat: `s${j}`,
          state: "idle",
        })),
        workingCount: 0,
        blockedCount: 0,
        waitCount: 0,
        doneTasks: 0,
        totalTasks: 0,
      }));
      const lay = constellationLayout({
        width: w,
        height: h,
        islands: crowdedIslands,
        devices: [],
        quotas: [],
      });
      const nodes = lay.islands.map((isl) => ({ x: isl.cx, y: isl.cy, vx: 0, vy: 0, r: isl.r }));
      let settledAt = -1;
      for (let step = 1; step <= 240; step++) {
        const res = stepSoftCosmosPhysics(
          nodes,
          1 / 60,
          { x: lay.centerX, y: lay.centerY },
          lay.bounds,
          { elapsedSec: step / 60 },
        );
        if (res.settled) {
          settledAt = step;
          break;
        }
      }
      assert.ok(
        settledAt > 0 && settledAt <= 185,
        `${w}x${h} with ${count} lines must settle within 3s (got step ${settledAt})`,
      );
      assert.ok(
        nodes.every((nd) => nd.vx === 0 && nd.vy === 0),
        "all velocities zero on settle",
      );
    }

    // 8. A dragged/pinned lone island stays where dropped instead of drifting back to center
    const dropped = [{ x: 100, y: 100, vx: 0, vy: 0, r: 52, pinned: true }];
    const dropBounds = { left: 18, right: 942, top: 18, bottom: 420 };
    for (let step = 0; step < 360; step++) {
      stepSoftCosmosPhysics(dropped, 1 / 60, { x: 480, y: 219 }, dropBounds);
    }
    assert.equal(dropped[0]?.x, 100, "pinned lone island must stay at dropped X");
    assert.equal(dropped[0]?.y, 100, "pinned lone island must stay at dropped Y");

    // 9. Issue #658: a dragged/pinned pebble holds its exact drop spot while neighbors make way
    const overlapPair = [
      { x: 500, y: 220, vx: 0, vy: 0, r: 80, pinned: true, pinOrder: 1 },
      { x: 540, y: 220, vx: 0, vy: 0, r: 64, pinned: false, pinOrder: 0 },
    ];
    for (let step = 0; step < 240; step++) {
      const res = stepSoftCosmosPhysics(overlapPair, 1 / 60, { x: 520, y: 220 }, dropBounds, {
        breatheIdx: 0,
        elapsedSec: step / 60,
      });
      if (res.settled) break;
    }
    assert.equal(overlapPair[0]?.x, 500, "dragged pebble X must not be pushed by neighbor");
    assert.equal(overlapPair[0]?.y, 220, "dragged pebble Y must not be pushed by neighbor");
    assert.ok((overlapPair[1]?.x ?? 0) > 610, "unpinned neighbor must make way for dragged pebble");

    // 10. Chain priority: newly dragged node beats previously dragged node, which beats unpinned node
    const chain = [
      { x: 460, y: 220, vx: 0, vy: 0, r: 60, pinned: true, pinOrder: 2 },
      { x: 480, y: 220, vx: 0, vy: 0, r: 60, pinned: true, pinOrder: 1 },
      { x: 540, y: 220, vx: 0, vy: 0, r: 60, pinned: false, pinOrder: 0 },
    ];
    for (let step = 0; step < 240; step++) {
      const res = stepSoftCosmosPhysics(chain, 1 / 60, { x: 480, y: 220 }, dropBounds, {
        elapsedSec: step / 60,
      });
      if (res.settled) break;
    }
    assert.equal(chain[0]?.x, 460, "most recently dragged pebble holds exact X");
    assert.equal(chain[0]?.y, 220, "most recently dragged pebble holds exact Y");
    assert.ok((chain[1]?.x ?? 0) > 540, "older pinned pebble makes way for newer dragged pebble");
    assert.ok((chain[2]?.x ?? 0) > (chain[1]?.x ?? 0) + 80, "unpinned neighbor also makes way");

    // 11. Immediate post-open drag (only 24 pre-steps, live neighbor velocity + hover breathe)
    const fleetLay = constellationLayout({
      width: 1470,
      height: 760,
      islands: ["starter", "my-fleet", "scale-fleet", "solo-desk", "team-line"].map(
        (line, idx) => ({
          line,
          mode: line === "solo-desk" ? ("mesh" as const) : ("star" as const),
          team: false,
          hubName: line === "solo-desk" ? null : "hub",
          seats: Array.from({ length: [2, 6, 12, 1, 4][idx] ?? 2 }, (_, j) => ({
            seat: j === 0 ? "hub" : `s${j}`,
            state: "idle",
          })),
          workingCount: 0,
          blockedCount: 0,
          waitCount: 0,
          doneTasks: 0,
          totalTasks: 0,
        }),
      ),
      devices: [],
      quotas: [],
    });
    for (const targetLine of ["starter", "my-fleet", "scale-fleet"]) {
      const simNodes = fleetLay.islands.map((isl) => ({
        line: isl.line,
        x: isl.cx,
        y: isl.cy,
        vx: 0,
        vy: 0,
        r: isl.r,
        pinned: false,
        pinOrder: 0,
      }));
      for (let s = 0; s < 24; s++) {
        stepSoftCosmosPhysics(
          simNodes,
          1 / 60,
          { x: fleetLay.centerX, y: fleetLay.centerY },
          fleetLay.bounds,
          { elapsedSec: s / 60 },
        );
      }
      const idx = simNodes.findIndex((nd) => nd.line === targetLine);
      const startX = simNodes[idx]?.x ?? 0;
      const startY = simNodes[idx]?.y ?? 0;
      for (let s = 1; s <= 6; s++) {
        const nd = simNodes[idx];
        if (!nd) continue;
        nd.pinned = true;
        nd.pinOrder = 1;
        nd.x = Math.max(fleetLay.bounds.left + nd.r + 4, startX - s * 45);
        nd.y = Math.max(fleetLay.bounds.top + nd.r + 4, startY - s * 4);
        nd.vx = 0;
        nd.vy = 0;
        stepSoftCosmosPhysics(
          simNodes,
          1 / 60,
          { x: fleetLay.centerX, y: fleetLay.centerY },
          fleetLay.bounds,
          { draggedIdx: idx },
        );
      }
      const dropX = simNodes[idx]?.x ?? 0;
      const dropY = simNodes[idx]?.y ?? 0;
      for (let s = 1; s <= 240; s++) {
        const res = stepSoftCosmosPhysics(
          simNodes,
          1 / 60,
          { x: fleetLay.centerX, y: fleetLay.centerY },
          fleetLay.bounds,
          { breatheIdx: idx, elapsedSec: s / 60 },
        );
        if (res.settled) break;
      }
      assert.equal(simNodes[idx]?.x, dropX, `${targetLine} must hold X after immediate drag`);
      assert.equal(simNodes[idx]?.y, dropY, `${targetLine} must hold Y after immediate drag`);
    }

    // 12. Edge-crush protection: Power-Voronoi never overlaps even at small d, and wall-trapped
    //     pebbles glide tangentially away (with corner recoil) instead of crushing into neighbors.
    const edgeBounds = { left: 220, right: 980, top: 18, bottom: 520 };
    for (const d of [36, 50, 65, 85, 125]) {
      const tightPair = [
        { x: 500, y: 260, r: 74 },
        { x: 500 + d, y: 260, r: 54 },
      ];
      const p1 = computePowerVoronoiPebble(0, tightPair, edgeBounds);
      const p2 = computePowerVoronoiPebble(1, tightPair, edgeBounds);
      const maxX1 = Math.max(...p1.map((p) => p.x));
      const minX2 = Math.min(...p2.map((p) => p.x));
      const expectedGap = Math.min(SOFT_COSMOS_CONFIG.GAP, d * 0.25);
      assert.ok(
        minX2 - maxX1 >= expectedGap - 1,
        `Voronoi pebbles at d=${d} must preserve non-overlapping channel (got ${(minX2 - maxX1).toFixed(2)}, want >= ${expectedGap - 1})`,
      );
    }

    // Dragging/pinning a larger pebble against a smaller pebble flush at the right wall
    const wallPair = [
      { x: edgeBounds.right - 98, y: 260, vx: 0, vy: 0, r: 74, pinned: true, pinOrder: 2 },
      { x: edgeBounds.right - 58, y: 266, vx: 0, vy: 0, r: 54, pinned: false, pinOrder: 0 },
    ];
    assert.equal(hasOverlappingCosmosPebbles(wallPair, edgeBounds), true);
    for (let step = 1; step <= 240; step++) {
      const res = stepSoftCosmosPhysics(wallPair, 1 / 60, { x: 600, y: 269 }, edgeBounds, {
        elapsedSec: step / 60,
      });
      if (res.settled) break;
    }
    const wallDist = Math.hypot(
      (wallPair[1]?.x ?? 0) - (wallPair[0]?.x ?? 0),
      (wallPair[1]?.y ?? 0) - (wallPair[0]?.y ?? 0),
    );
    assert.ok(
      wallDist >= (74 + 54) * 0.88,
      `wall-pressed pebbles must glide apart instead of staying crushed (got d=${wallDist.toFixed(1)})`,
    );
    assert.equal(hasOverlappingCosmosPebbles(wallPair, edgeBounds), false);
    const wp1 = computePowerVoronoiPebble(0, wallPair, edgeBounds);
    const wp2 = computePowerVoronoiPebble(1, wallPair, edgeBounds);
    assert.ok(wp1.length >= 6 && wp2.length >= 6);

    // Corner-trapped pair (both pinned at bottom-right corner after narrowing viewport)
    const cornerPair = [
      {
        x: edgeBounds.right - 78,
        y: edgeBounds.bottom - 78,
        vx: 0,
        vy: 0,
        r: 74,
        pinned: true,
        pinOrder: 1,
      },
      {
        x: edgeBounds.right - 58,
        y: edgeBounds.bottom - 58,
        vx: 0,
        vy: 0,
        r: 54,
        pinned: true,
        pinOrder: 0,
      },
    ];
    assert.equal(hasOverlappingCosmosPebbles(cornerPair, edgeBounds), true);
    for (let step = 1; step <= 240; step++) {
      const res = stepSoftCosmosPhysics(cornerPair, 1 / 60, { x: 600, y: 269 }, edgeBounds, {
        elapsedSec: step / 60,
      });
      if (res.settled) break;
    }
    const cornerDist = Math.hypot(
      (cornerPair[1]?.x ?? 0) - (cornerPair[0]?.x ?? 0),
      (cornerPair[1]?.y ?? 0) - (cornerPair[0]?.y ?? 0),
    );
    assert.ok(
      cornerDist >= (74 + 54) * 0.88,
      `corner-trapped pebbles must separate cleanly (got d=${cornerDist.toFixed(1)})`,
    );
  });

  it("classifies 3-tier seat-arc layouts purely by seat count and aligns working arcs with busy count", () => {
    const d = fourPointStarD(10, 20, 6);
    assert.ok(d.startsWith("M ") && d.includes(" Q ") && d.endsWith(" Z"));
    assert.equal(seatVisualState({ state: "working" }), "working");
    assert.equal(seatVisualState({ state: "running" }), "working");
    assert.equal(
      seatVisualState({ state: "starting" }),
      "waiting",
      "starting seats must not draw as working/busy arcs",
    );
    assert.equal(seatVisualState({ state: "blocked" }), "blocked");
    assert.equal(seatVisualState({ state: "offline" }), "waiting");
    assert.equal(seatVisualState({ state: "failed" }), "failed");
    assert.equal(seatVisualState({ state: "start_failed" }), "failed");
    assert.equal(seatVisualState({ state: "idle" }), "idle");

    const t1 = classifyInteriorTier([{ seat: "a", state: "idle" }]);
    assert.equal(t1.tier, 1);
    const t2 = classifyInteriorTier([
      { seat: "a", state: "idle" },
      { seat: "b", state: "working" },
      { seat: "c", state: "blocked" },
    ]);
    assert.equal(t2.tier, 2);
    assert.equal(t2.seats[0]?.["seat"], "c", "blocked seat sorts ahead of working/idle");
    const t3 = classifyInteriorTier(
      Array.from({ length: 9 }, (_, i) => ({
        seat: `s-${i}`,
        state: i === 8 ? "failed" : i === 7 ? "starting" : i === 6 ? "working" : "idle",
      })),
    );
    assert.equal(t3.tier, 3);
    assert.equal(t3.seats[0]?.["seat"], "s-8", "failed seat sorts first on 8+ seat dual ring");
  });

  it("reads real local-process SeatSignals and AccountStatus without fabricating percentages, account paths, or P1 tags (#646)", () => {
    const now = Date.parse("2026-12-24T12:00:00Z");

    // 1. Real SeatSignals: quota_level === "at" triggers "Quota reached", context.used_percent === 91 triggers critical,
    //    and context.state === "unknown" returns null.
    const atSignals: SeatSignals = {
      question: null,
      context: {
        state: "known",
        used_percent: 91,
        window_tokens: 200_000,
        source: "statusline",
        observed_at: "2026-12-24T11:58:00Z",
      },
      background: { state: "unknown", reason: "not_read" },
      quota_level: "at",
    };
    const unknownSignals: SeatSignals = {
      question: null,
      context: { state: "unknown", reason: "not_read" },
      background: { state: "unknown", reason: "not_read" },
      quota_level: "unknown",
    };

    const atSeat = {
      seat: "coder",
      user: "alice",
      host: "claude-code",
      account: "~/.claude-work",
      account_ref: "ref_work",
      state: "working",
      instance: "inst_1",
      signals: atSignals,
    };
    const unknownSeat = {
      seat: "helper",
      user: "alice",
      host: "codex",
      account: null,
      state: "idle",
      instance: "inst_2",
      signals: unknownSignals,
    };

    assert.equal(quotaLevel(atSeat), "at");
    assert.equal(quotaLevel(unknownSeat), null);
    assert.equal(context(atSeat), 0.91);
    assert.deepEqual(contextHealth(atSeat), {
      pct: 91,
      ratio: 0.91,
      tier: "critical",
      label: "critical",
    });
    assert.equal(context(unknownSeat), null);
    assert.equal(contextHealth(unknownSeat), null);

    // "Quota reached" attention card fires for real signals.quota_level === "at"
    const attn = attentionItems(
      new Map<string, Record<string, unknown>>([
        ["coder", atSeat],
        ["helper", unknownSeat],
      ]),
      new Map(),
      "mac-mini",
    );
    assert.equal(attn.length, 1);
    assert.equal(attn[0]?.kind, "quota");
    assert.equal(attn[0]?.badge, "Quota reached");

    // 2. Without local.status.accounts[].quota, ZERO percentages (no 36/38/82/84/100) are invented;
    //    seats with only quota_level express that level in words ("quota reached", "near limit", "ok"),
    //    and only quota_level === "unknown" says "unreported".
    const nearOnlySig: SeatSignals = {
      question: null,
      context: { state: "unknown", reason: "not_read" },
      background: { state: "unknown", reason: "not_read" },
      quota_level: "near",
    };
    const remoteNearSeat = {
      seat: "remote-worker",
      user: "alice",
      device_name: "linux-box",
      host: "claude-code",
      account: "work-remote",
      state: "working",
      instance: "inst_r",
      signals: nearOnlySig,
    };

    const poolsNoSource = accountQuotaPools(
      [atSeat, remoteNearSeat, unknownSeat],
      "alice",
      [],
      now,
    );
    const workNoSource = poolsNoSource.find((p) => p.label === "~/.claude-work");
    assert.equal(workNoSource?.level, "at");
    assert.equal(workNoSource?.usedPct, null, "must not invent 100% from quota_level alone");
    assert.equal(workNoSource?.sub, "quota reached");
    const nearNoSource = poolsNoSource.find((p) => p.label === "work-remote");
    assert.equal(nearNoSource?.level, "near");
    assert.equal(nearNoSource?.usedPct, null, "must not invent 84% from quota_level alone");
    assert.equal(nearNoSource?.sub, "near limit");
    const unkNoSource = poolsNoSource.find((p) => p.label === "unknown");
    assert.equal(unkNoSource?.sub, "unreported");

    const resNoSource = sharedResourceGraph(
      [
        {
          line: "alpha",
          objects: new Map<string, Record<string, unknown>>([
            ["coder", atSeat],
            ["remote-worker", remoteNearSeat],
            ["helper", unknownSeat],
          ]),
        },
      ],
      "mac-mini",
      "alice",
      [],
      now,
    );
    const cardNoSource = resNoSource.quotas.find((q) => q.label === "~/.claude-work");
    assert.equal(cardNoSource?.level, "at");
    assert.equal(cardNoSource?.usedPct, undefined, "must not invent 100%/82%/38% on resource card");
    assert.equal(cardNoSource?.sub, "quota reached");
    const nearCardNoSource = resNoSource.quotas.find((q) => q.label === "work-remote");
    assert.equal(nearCardNoSource?.level, "near");
    assert.equal(nearCardNoSource?.usedPct, undefined);
    assert.equal(nearCardNoSource?.sub, "near limit");

    // Dead legacy fields (signals.context.used, signals.context_window, signals.quota.level) are ignored
    assert.equal(context({ signals: { context: { used: 0.75 } } }), null);
    assert.equal(context({ signals: { context_window: { used_percentage: 75 } } }), null);
    assert.equal(quotaLevel({ signals: { quota: { level: "at" } } }), null);

    // 3. Unknown accounts are never fabricated as ~/.claude, ~/.codex, antigravity, or ~/.dsh
    const unknownHostSeats = [
      {
        seat: "s1",
        user: "alice",
        host: "claude-code",
        account: null,
        instance: "i1",
        signals: unknownSignals,
      },
      {
        seat: "s2",
        user: "alice",
        host: "codex",
        account: null,
        instance: "i2",
        signals: unknownSignals,
      },
      {
        seat: "s3",
        user: "alice",
        host: "dsh",
        account: null,
        instance: "i3",
        signals: unknownSignals,
      },
      {
        seat: "s4",
        user: "alice",
        host: "antigravity",
        account: null,
        instance: "i4",
        signals: unknownSignals,
      },
    ];
    const unknownPools = accountQuotaPools(unknownHostSeats, "alice", [], now);
    assert.equal(unknownPools.length, 4);
    for (const p of unknownPools) {
      assert.equal(
        p.label,
        "unknown",
        `host ${p.host} must not invent path default, got ${p.label}`,
      );
      assert.equal(p.usedPct, null);
      assert.equal(p.sub, "unreported");
    }

    // 4. Real AccountStatus[] & RemoteAccount[] surface exact used_percent + absolute observation time,
    //    never round <100 up to 100%, trust local process `level` as-is, and mark past resets_at honestly.
    const localAccts: AccountStatus[] = [
      {
        account_ref: "ref_work",
        host: "claude-code",
        account_label: "~/.claude-work",
        config_dir: "~/.claude-work",
        quota: {
          state: "known",
          level: "near",
          source: "statusline",
          observed_at: "2026-12-24T11:55:00Z",
          windows: [
            { group: null, name: "five_hour", used_percent: 45, resets_at: "2026-12-24T11:00:00Z" },
            {
              group: null,
              name: "weekly",
              used_percent: 99.6,
              resets_at: "2026-12-24T14:30:00Z",
            },
          ],
        },
      },
      {
        account_ref: "ref_lim",
        host: "codex",
        account_label: "~/.codex",
        config_dir: "~/.codex",
        quota: {
          state: "limited",
          since: "2026-12-24T11:48:00Z",
          source: "hook",
        },
      },
      {
        account_ref: "ref_dsh",
        host: "dsh",
        account_label: "~/.dsh",
        config_dir: "~/.dsh",
        quota: { state: "unknown", reason: "unsupported_host" },
      },
    ];
    const remoteAccts: RemoteAccount[] = [
      {
        account_ref: "ref_remote_work",
        device_name: "linux-box",
        host: "claude-code",
        account_label: "work-remote",
        quota: {
          state: "known",
          level: "near",
          source: "statusline",
          observed_at: "2026-12-24T11:50:00Z",
          windows: [{ group: null, name: "five_hour", used_percent: 87, resets_at: null }],
        },
      },
    ];

    const expectedObsSameDay = formatQuotaObservedAt("2026-12-24T11:55:00Z", now);
    assert.match(expectedObsSameDay, /^\d{2}:\d{2}$/, "same-day observed_at formats as HH:MM");
    const prevDayIso = new Date(now - 36 * 3600_000).toISOString();
    assert.match(
      formatQuotaObservedAt(prevDayIso, now),
      /^\d{2}-\d{2} \d{2}:\d{2}$/,
      "cross-day same-year observed_at includes MM-DD",
    );
    assert.equal(formatQuotaResetShort("2026-12-24T14:30:00Z", now), "resets in 2h30m");
    assert.equal(
      formatQuotaResetShort("2026-12-24T11:00:00Z", now),
      "from before reset",
      "past resets_at must say from before reset, never resets soon",
    );

    // 99.6 with level: "near" must stay level === "near" AND display 99% (never rounded to 100% / "at")
    const knownNorm = normalizeAccountQuota(localAccts[0]?.quota, now);
    assert.equal(knownNorm?.usedPct, 99, "99.6 must not round up to 100%");
    assert.equal(knownNorm?.summary, "99%");
    assert.equal(
      knownNorm?.level,
      "near",
      "must trust local process level as-is without overriding",
    );
    assert.equal(knownNorm?.observedLabel, expectedObsSameDay);
    assert.ok(
      knownNorm?.detail.includes("weekly 99%") &&
        knownNorm?.detail.includes("five_hour 45% (from before reset)") &&
        knownNorm?.detail.includes(`as of ${expectedObsSameDay}`),
    );

    const limNorm = normalizeAccountQuota(localAccts[1]?.quota, now);
    assert.equal(limNorm?.state, "limited");
    assert.equal(limNorm?.level, "at");
    assert.equal(limNorm?.usedPct, null, "limited state has no measured percentage");
    assert.equal(limNorm?.summary, "limited");
    assert.equal(limNorm?.observedLabel, formatQuotaObservedAt("2026-12-24T11:48:00Z", now));

    const matchedRef = matchLocalAccountQuota(
      "claude-code",
      null,
      "ref_work",
      localAccts as never,
      now,
    );
    assert.equal(matchedRef?.usedPct, 99);

    // RemoteAccount matching surfaces remote device account percentage cleanly
    const poolsWithRemote = accountQuotaPools(
      [remoteNearSeat],
      "alice",
      [...localAccts, ...remoteAccts] as never,
      now,
    );
    assert.equal(poolsWithRemote[0]?.usedPct, 87);
    assert.equal(poolsWithRemote[0]?.level, "near");
    assert.equal(
      poolsWithRemote[0]?.observedLabel,
      formatQuotaObservedAt("2026-12-24T11:50:00Z", now),
    );

    // 5. Blocked seat with no priority given has priority === null (never defaulted to P1)
    const blockedNoPriority: SeatSignals = {
      question: {
        kind: "permission",
        tool: "Bash",
        text: "Approve command?",
        options: null,
        since: "2026-12-24T11:59:00Z",
      },
      context: { state: "unknown", reason: "not_read" },
      background: { state: "unknown", reason: "not_read" },
      quota_level: "ok",
    };
    const lay = territoryLayout({
      objects: [
        { seat: "hub", user: "alice", state: "idle", instance: "i0", signals: unknownSignals },
        { seat: "s1", user: "alice", state: "blocked", instance: "i1", signals: blockedNoPriority },
        { seat: "s2", user: "alice", state: "idle", instance: "i2", signals: unknownSignals },
        { seat: "s3", user: "alice", state: "idle", instance: "i3", signals: unknownSignals },
        { seat: "s4", user: "alice", state: "idle", instance: "i4", signals: unknownSignals },
        { seat: "s5", user: "alice", state: "idle", instance: "i5", signals: unknownSignals },
      ],
      rules: { version: 2, star: { hub: "hub" } },
      localDevice: "mac-mini",
      me: "alice",
      width: 1100,
    });
    const blockedNode = lay.nodes.find((n) => n.name === "s1");
    assert.ok(blockedNode !== undefined);
    assert.equal(
      seatQuestion(blockedNode.obj)?.priority ?? null,
      null,
      "blocked seat without priority must not default to P1",
    );
  });

  it("prefers account_label over full config_dir path while preserving accountPath for tooltips (#649)", () => {
    const now = Date.parse("2026-12-24T12:00:00Z");
    const liveAccounts: AccountStatus[] = [
      {
        account_ref: "acct_work",
        host: "claude-code",
        account_label: "work",
        config_dir: "/Users/alice/.claude-work",
        quota: {
          state: "known",
          level: "near",
          source: "statusline",
          observed_at: "2026-12-24T11:55:00Z",
          windows: [
            {
              group: null,
              name: "five_hour",
              used_percent: 84,
              resets_at: "2026-12-24T14:00:00Z",
            },
          ],
        },
      },
      {
        account_ref: "acct_personal",
        host: "claude-code",
        account_label: "personal",
        config_dir: "/Users/alice/.claude-personal",
        quota: {
          state: "known",
          level: "ok",
          source: "statusline",
          observed_at: "2026-12-24T11:56:00Z",
          windows: [
            {
              group: null,
              name: "five_hour",
              used_percent: 22,
              resets_at: "2026-12-24T15:00:00Z",
            },
          ],
        },
      },
    ];
    const remoteAccounts: RemoteAccount[] = [
      {
        account_ref: "acct_remote_lab",
        host: "codex",
        device_name: "lab-linux",
        account_label: "lab-codex",
        quota: {
          state: "known",
          level: "ok",
          source: "codex",
          observed_at: "2026-12-24T11:57:00Z",
          windows: [{ group: null, name: "five_hour", used_percent: 31, resets_at: null }],
        },
      },
    ];

    const objs = new Map<string, Record<string, unknown>>([
      [
        "s-work",
        {
          seat: "s-work",
          user: "alice",
          host: "claude-code",
          account: "/Users/alice/.claude-work",
          account_label: "work",
          account_ref: "acct_work",
          state: "working",
          instance: "i1",
          signals: {
            question: null,
            context: { state: "unknown", reason: "not_read" },
            background: { state: "unknown", reason: "not_read" },
            quota_level: "at",
          },
        },
      ],
      [
        "s-personal",
        {
          seat: "s-personal",
          user: "alice",
          host: "claude-code",
          // Even when the seat carries only the full path, matched AccountStatus supplies account_label.
          account: "/Users/alice/.claude-personal",
          account_ref: "acct_personal",
          state: "idle",
          instance: "i2",
        },
      ],
      [
        "s-remote",
        {
          seat: "s-remote",
          user: "alice",
          host: "codex",
          device_name: "lab-linux",
          account: null,
          account_label: null,
          account_ref: "acct_remote_lab",
          state: "idle",
          instance: null,
        },
      ],
    ]);

    const allAccts = [...liveAccounts, ...remoteAccounts];
    const pools = accountQuotaPools(objs.values(), "alice", allAccts as never, now);
    const workPool = pools.find((p) => p.id === "claude-code|acct_work");
    const personalPool = pools.find((p) => p.id === "claude-code|acct_personal");
    const remotePool = pools.find((p) => p.id === "codex|acct_remote_lab");
    assert.equal(workPool?.label, "work");
    assert.equal(workPool?.accountPath, "/Users/alice/.claude-work");
    assert.equal(personalPool?.label, "personal");
    assert.equal(personalPool?.accountPath, "/Users/alice/.claude-personal");
    assert.equal(remotePool?.label, "lab-codex · lab-linux");
    assert.equal(remotePool?.accountPath, null);

    const graph = sharedResourceGraph(
      [{ line: "alpha", objects: objs }],
      "mac-mini",
      "alice",
      allAccts as never,
      now,
    );
    const qWork = graph.quotas.find((q) => q.id === "quota:claude-code|acct_work");
    const qPersonal = graph.quotas.find((q) => q.id === "quota:claude-code|acct_personal");
    const qRemote = graph.quotas.find((q) => q.id === "quota:codex|acct_remote_lab");
    assert.equal(qWork?.label, "work");
    assert.equal(qWork?.accountPath, "/Users/alice/.claude-work");
    assert.equal(qPersonal?.label, "personal");
    assert.equal(qPersonal?.accountPath, "/Users/alice/.claude-personal");
    assert.equal(qRemote?.label, "lab-codex · lab-linux");
    assert.equal(qRemote?.accountPath, undefined);

    const lay = constellationLayout({
      islands: [],
      devices: graph.devices,
      quotas: graph.quotas,
      width: 1100,
      height: 620,
    });
    assert.equal(
      lay.quotas.find((q) => q.id === "quota:claude-code|acct_work")?.accountPath,
      "/Users/alice/.claude-work",
    );

    const attn = attentionItems(objs, new Map(), "mac-mini");
    const quotaAlert = attn.find((a) => a.kind === "quota");
    assert.equal(quotaAlert?.title, "s-work · work");
  });

  it("distinguishes same-named local vs remote accounts (<label> · <device>), never borrows on unmatched account_ref, and rounds context < 100% down (#650)", () => {
    const now = Date.parse("2026-12-24T12:00:00Z");
    const localAccounts: AccountStatus[] = [
      {
        account_ref: "acct_local_work",
        host: "claude-code",
        account_label: "work",
        config_dir: "/Users/alice/.claude-work",
        quota: {
          state: "known",
          level: "ok",
          source: "statusline",
          observed_at: "2026-12-24T11:55:00Z",
          windows: [{ group: null, name: "five_hour", used_percent: 42, resets_at: null }],
        },
      },
      {
        account_ref: "acct_local_personal",
        host: "claude-code",
        account_label: "personal",
        config_dir: "/Users/alice/.claude-personal",
        quota: {
          state: "known",
          level: "ok",
          source: "statusline",
          observed_at: "2026-12-24T11:55:00Z",
          windows: [{ group: null, name: "five_hour", used_percent: 18, resets_at: null }],
        },
      },
    ];
    const remoteAccounts: RemoteAccount[] = [
      {
        account_ref: "acct_laptop_work",
        host: "claude-code",
        account_label: "work",
        device_name: "laptop",
        quota: {
          state: "known",
          level: "near",
          source: "statusline",
          observed_at: "2026-12-24T11:56:00Z",
          windows: [{ group: null, name: "five_hour", used_percent: 81, resets_at: null }],
        },
      },
      {
        account_ref: "acct_laptop_personal",
        host: "claude-code",
        account_label: "personal",
        device_name: "laptop",
        quota: {
          state: "known",
          level: "ok",
          source: "statusline",
          observed_at: "2026-12-24T11:56:00Z",
          windows: [{ group: null, name: "five_hour", used_percent: 33, resets_at: null }],
        },
      },
    ];
    const allAccounts = [...localAccounts, ...remoteAccounts];

    const objs = new Map<string, Record<string, unknown>>([
      [
        "local-work",
        {
          seat: "local-work",
          user: "alice",
          host: "claude-code",
          account: "/Users/alice/.claude-work",
          account_label: "work",
          account_ref: "acct_local_work",
          state: "working",
          instance: "i1",
        },
      ],
      [
        "local-personal",
        {
          seat: "local-personal",
          user: "alice",
          host: "claude-code",
          account: "/Users/alice/.claude-personal",
          account_label: "personal",
          account_ref: "acct_local_personal",
          state: "idle",
          instance: "i2",
        },
      ],
      [
        // Real RemoteSeatStatus shape: host/account/account_label are null; account_ref + device_name identify it.
        "remote-work",
        {
          seat: "remote-work",
          user: "alice",
          host: null,
          device_name: "laptop",
          account: null,
          account_label: null,
          account_ref: "acct_laptop_work",
          state: "working",
          instance: "laptop.1",
          signals: {
            question: null,
            context: { state: "unknown", reason: "not_read" },
            background: { state: "unknown", reason: "not_read" },
            quota_level: "at",
          } satisfies SeatSignals,
        },
      ],
      [
        "remote-personal",
        {
          seat: "remote-personal",
          user: "alice",
          host: null,
          device_name: "laptop",
          account: null,
          account_label: null,
          account_ref: "acct_laptop_personal",
          state: "idle",
          instance: "laptop.2",
        },
      ],
    ]);

    const pools = accountQuotaPools(objs.values(), "alice", allAccounts as never, now);
    assert.equal(pools.length, 4, "local and remote same-named accounts stay in 4 distinct pools");
    const byId = new Map(pools.map((p) => [p.id, p]));
    assert.equal(byId.get("claude-code|acct_local_work")?.label, "work");
    assert.equal(byId.get("claude-code|acct_local_work")?.usedPct, 42);
    assert.equal(byId.get("claude-code|acct_local_work")?.accountPath, "/Users/alice/.claude-work");
    assert.equal(byId.get("claude-code|acct_local_personal")?.label, "personal");
    assert.equal(byId.get("claude-code|acct_local_personal")?.usedPct, 18);
    assert.equal(byId.get("claude-code|acct_laptop_work")?.label, "work · laptop");
    assert.equal(byId.get("claude-code|acct_laptop_work")?.host, "claude-code");
    assert.equal(byId.get("claude-code|acct_laptop_work")?.usedPct, 81);
    assert.equal(byId.get("claude-code|acct_laptop_work")?.accountPath, null);
    assert.equal(byId.get("claude-code|acct_laptop_personal")?.label, "personal · laptop");
    assert.equal(byId.get("claude-code|acct_laptop_personal")?.usedPct, 33);

    const graph = sharedResourceGraph(
      [{ line: "alpha", objects: objs }],
      "desktop",
      "alice",
      allAccounts as never,
      now,
    );
    assert.equal(graph.quotas.length, 4);
    const qById = new Map(graph.quotas.map((q) => [q.id, q]));
    assert.equal(qById.get("quota:claude-code|acct_local_work")?.label, "work");
    assert.equal(qById.get("quota:claude-code|acct_local_work")?.usedPct, 42);
    assert.equal(qById.get("quota:claude-code|acct_laptop_work")?.label, "work · laptop");
    assert.equal(qById.get("quota:claude-code|acct_laptop_work")?.usedPct, 81);
    assert.equal(qById.get("quota:claude-code|acct_laptop_personal")?.label, "personal · laptop");
    assert.equal(qById.get("quota:claude-code|acct_laptop_personal")?.usedPct, 33);

    const attn = attentionItems(objs, new Map(), "desktop", new Map(), allAccounts as never);
    assert.equal(attn.find((a) => a.kind === "quota")?.title, "remote-work · work · laptop");

    // Unmatched account_ref must NEVER fall back to matching a same-named account by label or path
    assert.equal(
      matchLocalAccountRecord(
        "claude-code",
        "/Users/alice/.claude-work",
        "acct_missing",
        allAccounts as never,
        {
          accountLabel: "work",
        },
      ),
      null,
      "unmatched account_ref must return null instead of borrowing same-named local account",
    );
    const unmatchedPools = accountQuotaPools(
      [
        {
          seat: "orphan-remote",
          user: "alice",
          host: null,
          device_name: "laptop",
          account: null,
          account_label: null,
          account_ref: "acct_missing_remote",
          state: "idle",
          instance: "laptop.9",
        },
        {
          seat: "orphan-same-label",
          user: "alice",
          host: "claude-code",
          account: null,
          account_label: "work",
          account_ref: "acct_missing_work",
          state: "idle",
          instance: "i9",
        },
      ],
      "alice",
      allAccounts as never,
      now,
    );
    const orphanRemote = unmatchedPools.find((p) => p.id === "unknown|acct_missing_remote");
    const orphanSameLabel = unmatchedPools.find((p) => p.id === "claude-code|acct_missing_work");
    assert.equal(orphanRemote?.label, "unknown");
    assert.equal(orphanRemote?.usedPct, null);
    assert.equal(orphanRemote?.sub, "unreported");
    assert.equal(orphanSameLabel?.label, "work");
    assert.equal(
      orphanSameLabel?.usedPct,
      null,
      "unmatched account_ref with same label must not borrow local work quota (42%)",
    );

    // Context rounding: < 100 rounds down (99.6 -> 99%, never 100%); exact 100 stays 100%; IEEE-754 integers stay exact
    const nearFullSig: SeatSignals = {
      question: null,
      context: {
        state: "known",
        used_percent: 99.6,
        window_tokens: 200_000,
        source: "statusline",
        observed_at: "2026-12-24T11:58:00Z",
      },
      background: { state: "unknown", reason: "not_read" },
      quota_level: "ok",
    };
    const fullSig: SeatSignals = {
      ...nearFullSig,
      context: {
        state: "known",
        used_percent: 100,
        window_tokens: 200_000,
        source: "statusline",
        observed_at: "2026-12-24T11:58:00Z",
      },
    };
    const seatNearFull = {
      seat: "ctx-99",
      user: "alice",
      host: "claude-code",
      state: "working",
      instance: "i10",
      signals: nearFullSig,
    };
    const seatFull = {
      seat: "ctx-100",
      user: "alice",
      host: "claude-code",
      state: "working",
      instance: "i11",
      signals: fullSig,
    };
    assert.equal(floorSubHundredPercent(99.6), 99);
    assert.equal(floorSubHundredPercent(99.99), 99);
    assert.equal(floorSubHundredPercent(100), 100);
    assert.equal(floorSubHundredPercent(0.57 * 100), 57);
    assert.equal(contextHealth(seatNearFull)?.pct, 99);
    assert.equal(contextHealth(0.996)?.pct, 99);
    assert.equal(contextHealth(seatFull)?.pct, 100);
    assert.equal(contextHealth(1)?.pct, 100);
    assert.equal(contextHealth(0.57)?.pct, 57);
    assert.ok(
      seatLines(seatNearFull).meta.includes("context 99%"),
      `seatLines must not round 99.6 up to 100%, got: ${seatLines(seatNearFull).meta}`,
    );

    const lay = territoryLayout({
      objects: [
        { seat: "hub", user: "alice", state: "idle", instance: "i0" },
        seatNearFull,
        { seat: "idle-1", user: "alice", state: "idle", instance: "i1" },
        { seat: "idle-2", user: "alice", state: "idle", instance: "i2" },
        { seat: "idle-3", user: "alice", state: "idle", instance: "i3" },
        { seat: "idle-4", user: "alice", state: "idle", instance: "i4" },
      ],
      rules: { version: 2, star: { hub: "hub" } },
      localDevice: "desktop",
      me: "alice",
      width: 1100,
    });
    const ctx99Node = lay.nodes.find((n) => n.name === "ctx-99");
    assert.ok(ctx99Node !== undefined);
    assert.equal(
      contextHealth(ctx99Node.obj)?.pct,
      99,
      "in-place board node pct must display 99 for 99.6% context",
    );
  });

  it("filters routine $sys.seat.* and $sys.notice.* claim notices while keeping warning notices out of taskTreeSummary and attributed to their seat", () => {
    assert.deepEqual(systemSubjectSeat("$sys.notice.ui"), { channel: "notice", name: "ui" });
    assert.deepEqual(systemSubjectSeat("$sys.seat.worker-1"), {
      channel: "seat",
      name: "worker-1",
    });
    assert.equal(systemSubjectSeat("seat.ui"), null);

    const claimNotice = {
      id: "01JSYSCLAIM1",
      ts: "2026-12-25T09:15:00Z",
      subject: "$sys.notice.ui",
      from: { kind: "system" },
      origin: "system",
      reply_to: null,
      refs: [],
      body: "this session is now seat ui on line batolin; for how to use batolin, run: batolin guide\n",
    };
    const seatStateNotice = {
      id: "01JSYSSEAT1",
      ts: "2026-12-25T09:15:01Z",
      subject: "$sys.seat.ui",
      from: { kind: "system" },
      origin: "system",
      reply_to: null,
      refs: [],
      body: "seat ui is idle\n",
    };
    const warningNotice = {
      id: "01JSYSWARN1",
      ts: "2026-12-25T09:15:02Z",
      subject: "$sys.notice.api",
      from: { kind: "system" },
      origin: "system",
      reply_to: null,
      refs: [],
      body: "the rules no longer allow seat api to receive messages on t.deploy; 1 queued message was dropped\n",
    };
    const realTask = {
      id: "01JTASK1",
      ts: "2026-12-25T09:16:00Z",
      subject: "seat.ui",
      from: { kind: "seat", name: "router" },
      reply_to: null,
      refs: [],
      body: "Implement timeline collapse",
    };

    assert.equal(isRoutineSystemNotice(claimNotice as never), true);
    assert.equal(isRoutineSystemNotice(seatStateNotice as never), true);
    assert.equal(isRoutineSystemNotice(warningNotice as never), false);
    assert.equal(isRoutineSystemNotice(realTask as never), false);

    const states = new Map<string, Record<string, unknown>>([
      ["ui", { seat: "ui", state: "working", instance: "1.1" }],
      ["api", { seat: "api", state: "idle", instance: "1.2" }],
      ["router", { seat: "router", state: "idle", instance: "1.0" }],
    ]);
    const threads = buildThreads(
      [claimNotice, seatStateNotice, warningNotice, realTask] as never,
      states,
    );
    // Routine claim & $sys.seat notices must never create threads
    assert.equal(threads.has("01JSYSCLAIM1"), false);
    assert.equal(threads.has("01JSYSSEAT1"), false);

    // Non-routine system warning remains inspectable in Threads, attributed to @api (never @batolin),
    // and stays excluded from taskTreeSummary (bottom timeline rail) & task roots
    const warnThread = threads.get("01JSYSWARN1");
    assert.ok(warnThread !== undefined);
    assert.equal(isSystemNoticeThread(warnThread), true);
    assert.deepEqual(warnThread.participants, ["api"]);
    assert.deepEqual(warnThread.assignees, ["api"]);
    assert.equal(taskTreeSummary("01JSYSWARN1", threads, states), null);

    // Real task thread renders normally in taskTreeSummary
    const taskThread = threads.get("01JTASK1");
    assert.ok(taskThread !== undefined);
    assert.equal(isSystemNoticeThread(taskThread), false);
    const summary = taskTreeSummary("01JTASK1", threads, states);
    assert.equal(summary?.events[0]?.seat, "ui");

    // Drift guard: verify actual notice() templates produced by the local process in format.ts
    for (const raw of [
      notice({ kind: "claimed", seat: "ui", line: "batolin" }),
      notice({ kind: "claimed", seat: "ui", line: "batolin", again: true, ownEndpoint: true }),
      notice({ kind: "seat_state", seat: "ui", state: "working" }),
    ]) {
      assert.equal(
        isRoutineSystemNotice({
          id: "01JREALFMT",
          ts: "2026-12-25T09:16:00Z",
          subject: raw.subject,
          from: { kind: "system" },
          origin: "system",
          reply_to: null,
          refs: [],
          body: raw.body,
        } as never),
        true,
        `expected format.ts notice (${raw.subject}) to be recognized as routine: ${raw.body}`,
      );
    }
    const rejectedFmt = notice({
      kind: "message_rejected",
      seat: "ui",
      id: "01JF0000000000000000000000",
      reason: "not_allowed",
    });
    assert.equal(
      isRoutineSystemNotice({
        id: "01JREALREJ",
        ts: "2026-12-25T09:16:01Z",
        subject: rejectedFmt.subject,
        from: { kind: "system" },
        origin: "system",
        reply_to: null,
        refs: [],
        body: rejectedFmt.body,
      } as never),
      false,
    );

    // Regression: a newer $sys.notice.<seat> must NEVER steal blocked (`needs_you`) or `working`
    // (`active`) status from the seat's real open task thread.
    const blockedTask = {
      id: "01JBLKTASK",
      ts: "2026-12-25T09:20:00Z",
      subject: "seat.ui",
      from: { kind: "seat", name: "router" },
      reply_to: null,
      refs: [],
      body: "Run browser test",
    };
    const laterNotice = {
      id: "01JBLKNOTICE",
      ts: "2026-12-25T09:21:00Z",
      subject: "$sys.notice.ui",
      from: { kind: "system" },
      origin: "system",
      reply_to: null,
      refs: [],
      body: rejectedFmt.body,
    };
    const blockedStates = new Map<string, Record<string, unknown>>([
      [
        "ui",
        {
          seat: "ui",
          state: "blocked",
          instance: "1.1",
          attention: { kind: "permission", since: "2026-12-25T09:20:30Z" },
        },
      ],
      ["router", { seat: "router", state: "idle", instance: "1.0" }],
    ]);
    const blockedThreads = buildThreads([blockedTask, laterNotice] as never, blockedStates);
    assert.equal(blockedThreads.get("01JBLKTASK")?.status, "needs_you");
    assert.equal(blockedThreads.get("01JBLKNOTICE")?.status, "quiet");
    assert.deepEqual(blockedThreads.get("01JBLKNOTICE")?.assignees, ["ui"]);
    const blockedSummary = taskTreeSummary("01JBLKTASK", blockedThreads, blockedStates);
    assert.equal(blockedSummary?.root.status, "needs_you");
    assert.deepEqual(blockedSummary?.blockedSeats, ["ui"]);

    const workingStates = new Map<string, Record<string, unknown>>([
      ["ui", { seat: "ui", state: "working", instance: "1.1" }],
      ["router", { seat: "router", state: "idle", instance: "1.0" }],
    ]);
    const workingThreads = buildThreads(
      new Map<string, unknown>([
        [blockedTask.id, blockedTask],
        [laterNotice.id, laterNotice],
      ]).values() as never,
      workingStates,
    );
    assert.equal(workingThreads.get("01JBLKTASK")?.status, "active");
    assert.equal(workingThreads.get("01JBLKNOTICE")?.status, "quiet");
    const workingSummary = taskTreeSummary("01JBLKTASK", workingThreads, workingStates);
    assert.equal(workingSummary?.root.status, "active");
  });

  it("normalizes from.kind=person and person.<id> replies into a single You participant (#707)", () => {
    const threads = buildThreads(
      [
        {
          id: "p1",
          ts: "2026-12-25T07:00:00Z",
          subject: "seat.api",
          from: { kind: "person", user: "lan_3aalice" } as never,
          reply_to: null,
          refs: [],
          body: "status check",
        },
        {
          id: "r1",
          ts: "2026-12-25T07:00:10Z",
          subject: "person.lan_3aalice",
          from: seat("api"),
          reply_to: "p1",
          refs: [],
          body: "all green",
        },
      ],
      new Map([["api", { seat: "api", state: "idle" }]]),
    );
    const th = threads.get("p1");
    assert.ok(th !== undefined);
    assert.equal(th.opener, "You");
    assert.deepEqual(th.participants, ["You", "api"]);
    assert.equal(th.participants.includes("?"), false);
    assert.equal(th.participants.includes("lan_3aalice"), false);
  });

  it("keeps Needs-you seats in place on the board without elevating ghosts and reserves top room for Sources heading (#732)", () => {
    const lay = territoryLayout({
      objects: [
        { seat: "hub", user: "alice", device_name: "d1", state: "idle", instance: "i0" },
        {
          seat: "ask-seat",
          user: "alice",
          device_name: "d1",
          state: "blocked",
          instance: "i1",
          signals: { question: { kind: "question", text: "Which bundle?" } },
        },
        {
          seat: "perm-seat",
          user: "alice",
          device_name: "d1",
          state: "blocked",
          instance: "i2",
          signals: { question: { kind: "permission", text: "Allow write?" } },
        },
        {
          seat: "fail-seat",
          user: "alice",
          device_name: "d2",
          state: "failed",
          error: "exit 1",
          instance: "i3",
        },
        { seat: "w1", user: "alice", device_name: "d2", state: "idle", instance: "i4" },
        { seat: "w2", user: "alice", device_name: "d2", state: "idle", instance: "i5" },
        { seat: "feishu", state: "connected" },
        { seat: "cron", state: "disconnected" },
      ],
      rules: { version: 2, star: { hub: "hub" } },
      localDevice: "d1",
      me: "alice",
      width: 1200,
    });

    for (const s of ["ask-seat", "perm-seat", "fail-seat"]) {
      const node = lay.nodes.find((n) => n.name === s);
      assert.ok(node !== undefined, `${s} must remain in lay.nodes`);
    }
    assert.equal(lay.sources.length, 2);
    const minSrcY = Math.min(...lay.sources.map((s) => s.y));
    assert.ok(
      minSrcY >= 34,
      `sources must leave top margin for Sources heading (got y=${minSrcY})`,
    );
  });

  it("extracts and formats also_to co-recipients on multi-seat threads without self or duplicates (#837)", () => {
    assert.deepEqual(extractAlsoTo(null), []);
    assert.deepEqual(extractAlsoTo({ subject: "seat.qa" }), []);
    assert.deepEqual(
      extractAlsoTo({
        subject: "seat.qa",
        also_to: ["orch", "qa", "  ", "docs", "orch", 42 as unknown as string],
      }),
      ["orch", "docs"],
    );

    assert.equal(formatAlsoToNote([]), null);
    assert.deepEqual(formatAlsoToNote(["orch"]), {
      short: "also to @orch",
      full: "also to @orch",
      seats: ["orch"],
    });
    assert.deepEqual(formatAlsoToNote(["orch", "docs"]), {
      short: "also to @orch, @docs",
      full: "also to @orch, @docs",
      seats: ["orch", "docs"],
    });
    assert.deepEqual(formatAlsoToNote(["orch", "docs", "api", "ui"]), {
      short: "also to @orch, @docs +2",
      full: "also to @orch, @docs, @api, @ui",
      seats: ["orch", "docs", "api", "ui"],
    });

    const states = new Map<string, Record<string, unknown>>([
      ["qa", { seat: "qa", state: "idle", instance: "1.1" }],
      ["orch", { seat: "orch", state: "working", instance: "1.2" }],
    ]);
    const threads = buildThreads(
      [
        {
          id: "m-qa",
          ts: "2026-12-26T05:00:00Z",
          subject: "seat.qa",
          from: { kind: "person", name: "alice" },
          origin: "person",
          reply_to: null,
          refs: [],
          body: "Verify release checklist",
          also_to: ["orch"],
        },
        {
          id: "m-orch",
          ts: "2026-12-26T05:00:00Z",
          subject: "seat.orch",
          from: { kind: "person", name: "alice" },
          origin: "person",
          reply_to: null,
          refs: [],
          body: "Verify release checklist",
          also_to: ["qa"],
        },
        {
          id: "m-solo",
          ts: "2026-12-26T05:01:00Z",
          subject: "seat.qa",
          from: { kind: "person", name: "alice" },
          origin: "person",
          reply_to: null,
          refs: [],
          body: "Single-recipient check",
        },
      ],
      states,
    );

    const qaThread = threads.get("m-qa");
    const orchThread = threads.get("m-orch");
    const soloThread = threads.get("m-solo");
    assert.ok(qaThread && orchThread && soloThread);
    assert.equal(threadPrimarySeat(qaThread), "qa");
    assert.equal(threadPrimarySeat(orchThread), "orch");
    assert.deepEqual(threadAlsoTo(qaThread), ["orch"]);
    assert.deepEqual(threadAlsoTo(orchThread), ["qa"]);
    assert.deepEqual(threadAlsoTo(soloThread), []);

    const qaSummary = taskTreeSummary("m-qa", threads, states);
    const orchSummary = taskTreeSummary("m-orch", threads, states);
    const soloSummary = taskTreeSummary("m-solo", threads, states);
    assert.deepEqual(qaSummary?.alsoTo, ["orch"]);
    assert.deepEqual(orchSummary?.alsoTo, ["qa"]);
    assert.deepEqual(soloSummary?.alsoTo, []);
  });

  it("excludes collaborator seats from Needs you while keeping own local and remote seats", () => {
    // 1. Ownership classification across 0.6.x cloud shapes and 0.7.0 explicit-user shapes
    const ownLocal = { seat: "dev", state: "blocked", waiting_for: "Approve Bash", instance: "1" };
    const ownLocalNullUser = { seat: "local-null", state: "blocked", user: null, instance: "2" };
    const ownRemote = {
      seat: "office-dev",
      state: "blocked",
      waiting_for: "input needed",
      device_name: "office-mac",
      remote_reason: null,
      instance: "3",
    };
    const ownRemoteOffline = {
      seat: "api",
      state: "unknown",
      device_name: null,
      remote_reason: "offline",
      instance: null,
    };
    const ownRemoteExplicitOffline = {
      seat: "api-known",
      user: "zoe",
      state: "unknown",
      device_name: null,
      remote_reason: "hub_offline",
      instance: null,
    };
    const foreignCloud06 = {
      seat: "mick-desk",
      state: "blocked",
      waiting_for: "input needed",
      host: null,
      device_name: null,
      remote_reason: null,
      instance: "4",
    };
    const foreignCloudHolderOffline = {
      seat: "mick-old",
      state: "unknown",
      device_name: null,
      remote_reason: "holder_offline",
      instance: null,
    };
    const foreignLan07 = {
      seat: "sam-core",
      user: "lan:sam",
      state: "blocked",
      waiting_for: "Approve Bash",
      device_name: "sam-mbp",
      remote_reason: null,
      instance: "5",
    };
    const foreignNullUserRemote = {
      seat: "anon-col",
      user: null,
      state: "failed",
      device_name: null,
      remote_reason: null,
      instance: null,
    };

    assert.equal(isForeignSeat(ownLocal, "zoe"), false);
    assert.equal(isForeignSeat(ownLocalNullUser, "zoe"), false);
    assert.equal(isForeignSeat(ownRemote, "zoe"), false);
    assert.equal(isForeignSeat(ownRemoteOffline, "zoe"), false);
    assert.equal(isForeignSeat(ownRemoteExplicitOffline, "zoe"), false);
    assert.equal(isForeignSeat(foreignCloud06, "zoe"), true);
    assert.equal(isForeignSeat(foreignCloud06, ""), true);
    assert.equal(isForeignSeat(foreignCloudHolderOffline, "zoe"), true);
    assert.equal(isForeignSeat(foreignLan07, "lan:zoe"), true);
    assert.equal(isForeignSeat(foreignNullUserRemote, "lan:zoe"), true);

    // 2. attentionItems, inbox, and buildThreads exclude collaborator blocked/failed seats
    const states = new Map<string, Record<string, unknown>>([
      ["dev", ownLocal],
      ["office-dev", ownRemote],
      ["mick-desk", foreignCloud06],
      ["sam-core", foreignLan07],
      ["anon-col", foreignNullUserRemote],
    ]);
    const msgs = [
      {
        id: "m-mick",
        ts: "2026-12-29T07:00:00Z",
        subject: "seat.mick-desk",
        from: { kind: "seat", name: "router" },
        origin: "session",
        reply_to: null,
        refs: [],
        body: "Collaborator task",
      },
      {
        id: "m-sam",
        ts: "2026-12-29T07:01:00Z",
        subject: "seat.sam-core",
        from: { kind: "seat", name: "router" },
        origin: "session",
        reply_to: null,
        refs: [],
        body: "Another collaborator task",
      },
      {
        id: "m-own",
        ts: "2026-12-29T07:02:00Z",
        subject: "seat.office-dev",
        from: { kind: "person", name: "zoe" },
        origin: "person",
        reply_to: null,
        refs: [],
        body: "Own remote task",
      },
    ];
    const threads = buildThreads(msgs, states, { me: "lan:zoe" });
    assert.equal(threads.get("m-mick")?.status, "quiet");
    assert.equal(threads.get("m-sam")?.status, "quiet");
    assert.equal(threads.get("m-own")?.status, "needs_you");

    const items = attentionItems(states, threads, "my-mac", new Map(), [], { me: "lan:zoe" });
    assert.deepEqual(items.map((it) => it.seat).sort(), ["dev", "office-dev"]);
    assert.equal(items.find((it) => it.seat === "office-dev")?.where, "office-mac");

    const inboxRows = inbox(states.values(), "lan:zoe");
    assert.deepEqual(
      inboxRows.map((r) => r.seat),
      ["dev", "office-dev"],
    );
  });
});

describe("§4.15 & §6.2 cross-user openGates and evaluatePermissions (#1101)", () => {
  const OWNER = "lan:joseph";
  const ALICE = "lan:alice";
  const BOB = "lan:bob";

  const makeFiveSeats = () =>
    new Map<string, Record<string, unknown>>([
      ["dev", { seat: "dev", user: OWNER, state: "idle", instance: {} }],
      ["hiddenowner", { seat: "hiddenowner", user: OWNER, state: "idle", instance: {} }],
      [
        "alice-desk",
        { seat: "alice-desk", user: ALICE, device_name: null, state: "idle", instance: {} },
      ],
      [
        "alice-secret",
        { seat: "alice-secret", user: ALICE, device_name: null, state: "idle", instance: {} },
      ],
      ["bob-qa", { seat: "bob-qa", user: BOB, device_name: null, state: "idle", instance: {} }],
    ]);

  const rawRulesText = JSON.stringify(
    {
      version: 3,
      open: [
        {
          from: { user: ALICE, match: ["alice-desk"] },
          to: { match: ["dev"] },
          deliver: "turn",
        },
        {
          from: { match: ["dev"] },
          to: { user: ALICE, match: ["alice-desk"] },
          deliver: "turn",
        },
        {
          from: { user: BOB, match: ["bob-qa"] },
          to: { user: ALICE, match: ["alice-desk"] },
          deliver: "passive",
        },
      ],
    },
    null,
    2,
  );

  it("draws no fake passive gates when rules have no open entries (§6.2 default refusal)", () => {
    const seats = makeFiveSeats();
    const checked = validateRules(
      JSON.stringify({ version: 3 }),
      "shared",
      "rules/shared.json",
      EMPTY_DIRECTORY,
    );
    assert.deepEqual(checked.problems, []);
    assert.ok(checked.rules !== null);
    const closedDoc = rulesDocument(checked.rules).rules;

    assert.deepEqual(openGates(closedDoc, seats.values(), OWNER), []);
    assert.deepEqual(openGates(closedDoc, seats.values(), ALICE), []);
    assert.deepEqual(openGates({ version: 3, open: [] }, seats.values(), BOB), []);

    const lay = territoryLayout({
      objects: [...seats.values()],
      rules: closedDoc,
      localDevice: "joseph-mac",
      me: OWNER,
      width: 1100,
      openGatesList: openGates(closedDoc, seats.values(), OWNER),
    });
    assert.equal(lay.team, true);
    assert.equal(lay.gates.length, 0, "no gate pill may be drawn when nothing is open");

    const devPerm = evaluatePermissions(closedDoc, seats, OWNER, "dev");
    assert.equal(devPerm.outgoing.get("alice-desk")?.effect, "isolated");
    assert.equal(devPerm.outgoing.get("bob-qa")?.effect, "isolated");
    assert.equal(devPerm.outgoing.get("hiddenowner")?.effect, "allow");
  });

  it("matches §4.15 name lists (exact names and {prefix}) without treating arrays or invalid values as *", () => {
    assert.equal(matchesRuleNameList(["alice-desk"], "alice-desk"), true);
    assert.equal(matchesRuleNameList(["alice-desk"], "alice-secret"), false);
    assert.equal(matchesRuleNameList([{ prefix: "alice-" }], "alice-desk"), true);
    assert.equal(matchesRuleNameList([{ prefix: "alice-" }], "alice-secret"), true);
    assert.equal(matchesRuleNameList([{ prefix: "alice-" }], "bob-qa"), false);
    assert.equal(matchesRuleNameList("alice-desk", "alice-desk"), false);
    assert.equal(matchesRuleNameList(null, "alice-desk"), false);

    const checked = validateRules(rawRulesText, "shared", "rules/shared.json", EMPTY_DIRECTORY);
    assert.deepEqual(checked.problems, []);
    assert.ok(checked.rules !== null);
    const ownerRules = rulesDocument(checked.rules).rules;
    const seats = makeFiveSeats();

    const ownerGates = openGates(ownerRules, seats.values(), OWNER);
    assert.equal(ownerGates.length, 3);
    // Neither gate with alice covers alice-secret
    assert.deepEqual(ownerGates[0]?.seats, ["alice-desk"]);
    assert.deepEqual(ownerGates[1]?.seats, ["alice-desk"]);
    // Peer gate bob-qa -> alice-desk covers only bob-qa and alice-desk, never alice-secret
    assert.deepEqual(ownerGates[2]?.seats, ["bob-qa", "alice-desk"]);
  });

  it("resolves omitted user in open to the line owner across owner, alice, and bob views", () => {
    const checked = validateRules(rawRulesText, "shared", "rules/shared.json", EMPTY_DIRECTORY);
    assert.ok(checked.rules !== null);
    const ownerRules = rulesDocument(checked.rules).rules;
    const aliceRules = collaboratorView(rawRulesText, ALICE);
    const bobRules = collaboratorView(rawRulesText, BOB);

    const allSeats = makeFiveSeats();
    // On alice's real page (#1100): hiddenowner is not seen; dev, alice-desk, alice-secret, and bob-qa are.
    const aliceVisibleSeats = new Map(
      [...allSeats.entries()].filter(([name]) => name !== "hiddenowner"),
    );
    // On bob's real page (#1100): only bob-qa and alice-desk are seen.
    const bobVisibleSeats = new Map(
      [...allSeats.entries()].filter(([name]) => name === "bob-qa" || name === "alice-desk"),
    );

    assert.equal(resolveLineOwner(ownerRules, [...allSeats.values()], OWNER), OWNER);
    assert.equal(resolveLineOwner(aliceRules, [...aliceVisibleSeats.values()], ALICE), OWNER);
    assert.equal(resolveLineOwner(ownerRules, [...allSeats.values()], ALICE), OWNER);

    // Alice's page keeps BOTH gates between her and joseph plus bob's gate (3 total)
    const aliceGates = openGates(aliceRules, aliceVisibleSeats.values(), ALICE);
    assert.equal(aliceGates.length, 3);
    assert.deepEqual(
      aliceGates.map((g) => ({
        from: g.fromUser,
        to: g.toUser,
        deliver: g.maxDeliver,
        seats: g.seats,
      })),
      [
        { from: ALICE, to: OWNER, deliver: "turn", seats: ["dev"] },
        { from: OWNER, to: ALICE, deliver: "turn", seats: ["dev"] },
        { from: BOB, to: ALICE, deliver: "passive", seats: ["bob-qa"] },
      ],
    );

    // Even if joseph's dev seat is not in objects yet, alice is never mistaken for the owner
    const aliceOnlyOwnAndBob = [...aliceVisibleSeats.values()].filter((s) => s["seat"] !== "dev");
    const aliceGatesWithoutOwnerSeat = openGates(aliceRules, aliceOnlyOwnAndBob, ALICE);
    assert.equal(
      aliceGatesWithoutOwnerSeat.length,
      3,
      "both gates with the owner stay even before an owner seat appears",
    );

    // Territory layout staggers bidirectional gates between alice and joseph so they do not overlap
    const aliceLayout = territoryLayout({
      objects: [...aliceVisibleSeats.values()],
      rules: aliceRules,
      localDevice: "alice-mac",
      me: ALICE,
      width: 1100,
      openGatesList: aliceGates,
    });
    assert.equal(aliceLayout.gates.length, 3);
    const josephGates = aliceLayout.gates.filter((g) => g.fromUser === OWNER || g.toUser === OWNER);
    assert.equal(josephGates.length, 2);
    assert.notEqual(josephGates[0]?.y, josephGates[1]?.y, "two gates to one user must not stack");

    // Bob's page sees only his passive gate to alice-desk (never alice-secret, never owner)
    const bobGates = openGates(bobRules, bobVisibleSeats.values(), BOB);
    assert.deepEqual(
      bobGates.map((g) => ({
        from: g.fromUser,
        to: g.toUser,
        deliver: g.maxDeliver,
        seats: g.seats,
      })),
      [{ from: BOB, to: ALICE, deliver: "passive", seats: ["alice-desk"] }],
    );
  });

  it("evaluates dev -> alice-desk as open and enforces unidirectional open in evaluatePermissions", () => {
    const checked = validateRules(rawRulesText, "shared", "rules/shared.json", EMPTY_DIRECTORY);
    assert.ok(checked.rules !== null);
    const ownerRules = rulesDocument(checked.rules).rules;
    const aliceRules = collaboratorView(rawRulesText, ALICE);
    const seats = makeFiveSeats();

    // 1. dev -> alice-desk is allow (turn), both from joseph's page and from alice's page
    for (const [viewer, r] of [
      [OWNER, ownerRules],
      [ALICE, aliceRules],
    ] as const) {
      const devPerm = evaluatePermissions(r, seats, viewer, "dev");
      assert.equal(devPerm.outgoing.get("alice-desk")?.effect, "allow");
      assert.equal(devPerm.outgoing.get("alice-desk")?.maxDeliver, "turn");
      assert.equal(devPerm.outgoing.get("alice-secret")?.effect, "isolated");
      assert.equal(devPerm.outgoing.get("bob-qa")?.effect, "isolated");

      const hiddenPerm = evaluatePermissions(r, seats, viewer, "hiddenowner");
      assert.equal(hiddenPerm.outgoing.get("alice-desk")?.effect, "isolated");
    }

    // 2. Unidirectional open (§4.15): bob-qa -> alice-desk is allow (passive),
    //    while alice-desk -> bob-qa is isolated!
    const bobPerm = evaluatePermissions(ownerRules, seats, OWNER, "bob-qa");
    assert.equal(bobPerm.outgoing.get("alice-desk")?.effect, "allow");
    assert.equal(bobPerm.outgoing.get("alice-desk")?.maxDeliver, "passive");
    assert.equal(bobPerm.outgoing.get("alice-secret")?.effect, "isolated");
    assert.equal(bobPerm.outgoing.get("dev")?.effect, "isolated");
    assert.equal(bobPerm.incoming.get("alice-desk")?.effect, "isolated");

    const aliceDeskPerm = evaluatePermissions(aliceRules, seats, ALICE, "alice-desk");
    assert.equal(aliceDeskPerm.outgoing.get("dev")?.effect, "allow");
    assert.equal(aliceDeskPerm.outgoing.get("dev")?.maxDeliver, "turn");
    assert.equal(
      aliceDeskPerm.outgoing.get("bob-qa")?.effect,
      "isolated",
      "one-way open from bob-qa to alice-desk must not open alice-desk -> bob-qa",
    );
    assert.equal(aliceDeskPerm.incoming.get("bob-qa")?.effect, "allow");
    assert.equal(aliceDeskPerm.incoming.get("bob-qa")?.maxDeliver, "passive");
    assert.equal(aliceDeskPerm.outgoing.get("alice-secret")?.effect, "allow");

    assert.equal(
      dryRunDispatch(aliceRules, seats, ALICE, "alice-desk", "bob-qa", "passive").verdict,
      "deny",
    );
    assert.equal(
      dryRunDispatch(ownerRules, seats, OWNER, "bob-qa", "alice-desk", "passive").verdict,
      "allow",
    );
    assert.equal(
      dryRunDispatch(ownerRules, seats, OWNER, "bob-qa", "alice-desk", "turn").verdict,
      "deny",
    );
  });

  it("keeps demo/ui-demo.ts team-line and all demo lines valid under §4.15 validateRules", () => {
    const demoSrc = readFileSync(new URL("../demo/ui-demo.ts", import.meta.url), "utf8");
    assert.equal(
      demoSrc.includes("match: ["),
      true,
      "ui-demo.ts open rules must write match as a list",
    );
    assert.equal(
      /from:\s*\{\s*user:\s*ME\b/.test(demoSrc) || /to:\s*\{\s*user:\s*ME\b/.test(demoSrc),
      false,
      "ui-demo.ts must not write user for the line owner in open rules",
    );
    const demoTeamRules = {
      version: 3,
      limits: { seat_hour: 60 },
      star: { hub: "pm" },
      open: [
        {
          from: { match: ["pm"] },
          to: { user: "lan:sam", match: [{ prefix: "sam-" }] },
          deliver: "passive",
        },
        {
          from: { user: "lan:sam", match: [{ prefix: "sam-" }] },
          to: { match: ["pm"] },
          deliver: "passive",
        },
        {
          from: { match: ["pm"] },
          to: { user: "lan:mia", match: [{ prefix: "mia-" }] },
          deliver: "turn",
        },
        {
          from: { user: "lan:mia", match: [{ prefix: "mia-" }] },
          to: { match: ["pm"] },
          deliver: "turn",
        },
      ],
    };
    const checked = validateRules(
      JSON.stringify(demoTeamRules),
      "team-line",
      "lines/team-line/rules.json",
      EMPTY_DIRECTORY,
    );
    assert.deepEqual(checked.problems, []);
    assert.ok(checked.rules !== null);
  });

  it("never takes user: null or an absent user (older local process) for mine unless the seat is on this computer (#1100, #1112)", () => {
    const ME = "lan:joseph";
    const LOCAL = "joseph-mac";

    const localOmitted = { seat: "here-legacy", state: "idle", instance: "1.1" };
    const localNull = { seat: "here-null", user: null, state: "idle", instance: "1.2" };
    const localExplicitDevice = {
      seat: "here-named",
      user: null,
      device_name: LOCAL,
      state: "idle",
      instance: "1.3",
    };
    const remoteNullUnnamed = {
      seat: "ext-null",
      user: null,
      device_name: null,
      remote_reason: null,
      state: "idle",
      instance: "2.1",
    };
    const remoteOmittedUnnamed = {
      seat: "ext-legacy",
      device_name: null,
      remote_reason: null,
      state: "working",
      instance: "3.1",
    };
    const remoteOmittedOtherDev = {
      seat: "ext-box",
      device_name: "other-box",
      remote_reason: null,
      account: "secret@other",
      state: "working",
      instance: "4.1",
      signals: { quota_level: "at" },
    };

    // 1. resolveSeatUser: only seats on this computer default to `me` without a `user` string
    assert.equal(resolveSeatUser(localOmitted, ME, LOCAL), ME);
    assert.equal(resolveSeatUser(localNull, ME, LOCAL), ME);
    assert.equal(resolveSeatUser(localExplicitDevice, ME, LOCAL), ME);
    assert.notEqual(resolveSeatUser(remoteNullUnnamed, ME, LOCAL), ME);
    assert.notEqual(resolveSeatUser(remoteOmittedUnnamed, ME, LOCAL), ME);
    assert.notEqual(resolveSeatUser(remoteOmittedOtherDev, ME, LOCAL), ME);

    const states = new Map<string, Record<string, unknown>>([
      ["here-legacy", localOmitted],
      ["here-null", localNull],
      ["here-named", localExplicitDevice],
      ["ext-null", remoteNullUnnamed],
      ["ext-legacy", remoteOmittedUnnamed],
      ["ext-box", remoteOmittedOtherDev],
    ]);

    // 2. territoryLayout: all 3 local seats stay in own left zone; all 3 off-computer seats go to right "unknown" zone
    const lay = territoryLayout({
      objects: [...states.values()],
      rules: { version: 3 },
      localDevice: LOCAL,
      me: ME,
      width: 1100,
    });
    assert.equal(lay.team, true);
    const foreignZone = lay.zones.find((z) => z.isForeign);
    assert.equal(foreignZone?.user, "unknown");
    assert.equal(foreignZone?.seatCount, 3);
    for (const ownName of ["here-legacy", "here-null", "here-named"]) {
      assert.equal(lay.nodes.find((n) => n.name === ownName)?.isForeign, false, ownName);
    }
    for (const extName of ["ext-null", "ext-legacy", "ext-box"]) {
      assert.equal(lay.nodes.find((n) => n.name === extName)?.isForeign, true, extName);
    }

    // 3. evaluatePermissions: person & local seat cannot manage or message unknown off-computer seats without `open`
    const personPerm = evaluatePermissions({ version: 3 }, states, ME, "__person__", {
      localDevice: LOCAL,
    });
    assert.equal(personPerm.outgoing.get("here-legacy")?.effect, "allow");
    assert.equal(personPerm.outgoing.get("here-null")?.effect, "allow");
    for (const extName of ["ext-null", "ext-legacy", "ext-box"]) {
      const rel = personPerm.outgoing.get(extName);
      assert.equal(rel?.boundary, "cross_user", extName);
      assert.equal(rel?.canManage, false, extName);
      assert.equal(rel?.effect, "isolated", extName);
    }
    const seatPerm = evaluatePermissions({ version: 3 }, states, ME, "here-null", {
      localDevice: LOCAL,
    });
    assert.equal(seatPerm.outgoing.get("here-legacy")?.effect, "allow");
    for (const extName of ["ext-null", "ext-legacy", "ext-box"]) {
      assert.equal(seatPerm.outgoing.get(extName)?.effect, "isolated", extName);
    }

    // 4. activeFlowEdges & subtreeImpact: messages to unknown off-computer seats are `cross_user` and `foreignSeats`
    const rawMsgs = [
      msg({
        id: "m-ext-1",
        ts: "2026-12-28T10:00:00Z",
        subject: "seat.ext-legacy",
        from: seat("here-null"),
        body: "ping legacy remote",
      }),
      msg({
        id: "m-ext-2",
        ts: "2026-12-28T10:01:00Z",
        subject: "seat.ext-null",
        from: seat("here-legacy"),
        body: "ping null remote",
      }),
    ];
    const ths = buildThreads(rawMsgs, states);
    const flows = activeFlowEdges(rawMsgs, ths, null, states, ME, LOCAL);
    assert.equal(flows.find((f) => f.id === "here-null->ext-legacy")?.boundary, "cross_user");
    assert.equal(flows.find((f) => f.id === "here-legacy->ext-null")?.boundary, "cross_user");
    const imp = subtreeImpact("m-ext-1", ths, states, ME, LOCAL);
    assert.deepEqual(imp.foreignSeats, ["ext-legacy"]);
    assert.deepEqual(imp.workingSeats, []);

    // 5. sharedResourceGraph & accountQuotaPools: off-computer unknown/legacy seats never leak into own devices or quotas
    const res = sharedResourceGraph([{ line: "shared", objects: states }], LOCAL, ME);
    assert.deepEqual(
      res.devices.map((d) => d.label),
      [LOCAL],
      "must not merge other-box without user===me into own devices",
    );
    assert.deepEqual(res.quotas, [], "must not merge off-computer unknown seat accounts");
    const pools = accountQuotaPools(states.values(), ME, [], Date.now(), LOCAL);
    assert.deepEqual(
      pools.map((p) => p.seats),
      [["here-legacy", "here-null", "here-named"]],
      "only local own seats enter accountQuotaPools; off-computer unknown/legacy seats are excluded",
    );
  });
});
