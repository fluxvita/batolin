import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { RemoteAccount } from "../src/cloud/account-link.ts";
import type { AccountStatus } from "../src/local/admin.ts";
import type { SeatSignals } from "../src/local/signals.ts";
import { uiAssets } from "../src/ui/assets.ts";
import { createAvatarMedallion, getSeatAvatar } from "../src/ui/page/avatars.js";
import {
  collectMarqueeContainedKeys,
  initCanvasPanZoom,
  pruneStaleSelectedNodes,
} from "../src/ui/page/canvas-camera.js";
import { isSeatOffline, SEAT_STATE_TEXT, seatStateLabel } from "../src/ui/page/canvas-shared.js";
import {
  describeSeatOpenExposure,
  isSeatOpenUnasked,
  resolveSeatSandbox,
} from "../src/ui/page/capabilities.js";
import {
  createCollabViewController,
  revealSelectedThreadOnNarrow,
} from "../src/ui/page/collab-view.js";
import { renderConstellationCosmos } from "../src/ui/page/constellation.js";
import { seatVisualState } from "../src/ui/page/constellation-interior.js";
import { describeForYouSeatCaveats } from "../src/ui/page/for-you.js";
import { splitIslandMetaBits, territoryLayout } from "../src/ui/page/graph.js";
import { hostIconName } from "../src/ui/page/icons.js";
import { evictRemovedSeat, latestOnly, seatRow } from "../src/ui/page/model.js";
import { applyLogRecord, createOpsViewController } from "../src/ui/page/ops-view.js";
import { renderTerritoryCanvas, summarizeGroupPermission } from "../src/ui/page/overview.js";
import { renderPermissionInspector } from "../src/ui/page/perm-inspector.js";
import {
  createSeatDrawerController,
  NO_TRANSCRIPT_HOST_NOTE,
  TX_STREAM_THROTTLE_MS,
} from "../src/ui/page/seat-drawer.js";
import {
  buildThreads,
  formatQuotaObservedAt,
  formatWildcardTagTitle,
  normalizeWildcardPools,
  sharedResourceGraph,
  wildcardPrefixesByDevice,
} from "../src/ui/page/threads.js";
import { parseTimelineSizePref, TIMELINE_SIZE_PREF_KEY } from "../src/ui/page/timeline-rail.js";
import { type FakeEl, installFakeDom, PAGE } from "./ui-page-harness.ts";

describe("0034 controllers: overview constellation, board canvas & permission lens", () => {
  it("updates constellation spotlight in place on hover and clears stale dim on SVG mouseleave", () => {
    const dom = installFakeDom(["cosmos-viewport", "cosmos-stage", "cosmos-tooltip"]);
    try {
      const vp = dom.el("cosmos-viewport") as unknown as Record<string, unknown>;
      const stage = dom.el("cosmos-stage");
      const tip = dom.el("cosmos-tooltip") as unknown as Record<string, unknown>;
      vp["clientWidth"] = 1200;
      vp["getBoundingClientRect"] = () => ({ left: 0, top: 0, width: 1200, height: 560 });
      tip["style"] = {};
      tip["offsetWidth"] = 200;
      tip["offsetHeight"] = 48;

      const focusLog: (string | null)[] = [];
      renderConstellationCosmos({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: vp as never,
        stageEl: stage as never,
        tooltipEl: tip as never,
        currentLine: "alpha",
        islands: [
          {
            line: "alpha",
            mode: "star",
            team: false,
            hubName: "hub",
            seats: [{ seat: "hub", state: "working" }],
            blockedCount: 0,
            workingCount: 1,
            waitCount: 0,
            doneTasks: 0,
            totalTasks: 0,
          },
          {
            line: "beta",
            mode: "mesh",
            team: false,
            hubName: null,
            seats: [{ seat: "qa", state: "blocked" }],
            blockedCount: 1,
            workingCount: 0,
            waitCount: 0,
            doneTasks: 0,
            totalTasks: 0,
          },
        ],
        resources: { devices: [], quotas: [] },
        offsets: new Map(),
        focusKey: "line:alpha",
        onFocusChange: (k) => focusLog.push(k),
        onSelectLine: () => {},
        onQuickDispatchLine: () => {},
      });

      const svg = stage.children[0];
      assert.ok(svg !== undefined && svg.tag === "svg");
      const islands = dom.findAll(svg, (n) => n.attrs["data-const-line"] !== undefined);
      assert.equal(islands.length, 2);
      const [alpha, beta] = islands;
      assert.ok(alpha !== undefined && beta !== undefined);

      // Initial stale focusKey dimmed beta; leaving the SVG root must clear spotlight & notify null.
      assert.equal(beta.classList.contains("is-dim"), true);
      svg.listeners["mouseleave"]?.[0]?.({});
      assert.equal(beta.classList.contains("is-dim"), false);
      assert.equal(alpha.classList.contains("is-hi"), false);
      assert.deepEqual(focusLog, [null]);

      // Hovering alpha highlights in-place without rebuilding the SVG node.
      alpha.listeners["mouseenter"]?.[0]?.({ clientX: 400, clientY: 200 } as never);
      assert.equal(stage.children[0], svg);
      assert.equal(alpha.classList.contains("is-hi"), true);
      assert.equal(beta.classList.contains("is-dim"), true);
      assert.deepEqual(focusLog, [null, "line:alpha"]);

      // Leaving alpha restores full opacity on all islands.
      alpha.listeners["mouseleave"]?.[0]?.({});
      assert.equal(beta.classList.contains("is-dim"), false);
      assert.deepEqual(focusLog, [null, "line:alpha", null]);
    } finally {
      dom.restore();
    }
  });

  it("renders borderless single-clip frosted-grain Morandi pebbles and supports draggable resource cards", () => {
    const dom = installFakeDom(["cosmos-viewport", "cosmos-stage", "cosmos-tooltip"]);
    try {
      const vp = dom.el("cosmos-viewport") as unknown as Record<string, unknown>;
      const stage = dom.el("cosmos-stage");
      const tip = dom.el("cosmos-tooltip") as unknown as Record<string, unknown>;
      vp["clientWidth"] = 1200;
      vp["clientHeight"] = 620;
      vp["getBoundingClientRect"] = () => ({ left: 0, top: 0, width: 1200, height: 620 });
      tip["style"] = {};
      tip["offsetWidth"] = 200;
      tip["offsetHeight"] = 48;

      const savedLog: Map<string, { x: number; y: number }>[] = [];
      renderConstellationCosmos({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: vp as never,
        stageEl: stage as never,
        tooltipEl: tip as never,
        currentLine: "alpha",
        islands: [
          {
            line: "alpha",
            mode: "star",
            team: false,
            hubName: "hub",
            seats: [
              { seat: "hub", state: "working" },
              { seat: "ui", state: "idle" },
            ],
            blockedCount: 0,
            workingCount: 1,
            waitCount: 0,
            doneTasks: 1,
            totalTasks: 2,
          },
          {
            line: "beta",
            mode: "mesh",
            team: false,
            hubName: null,
            seats: [{ seat: "qa", state: "blocked" }],
            blockedCount: 1,
            workingCount: 0,
            waitCount: 0,
            doneTasks: 0,
            totalTasks: 0,
          },
        ],
        resources: {
          devices: [
            {
              id: "dev:mac",
              kind: "device",
              label: "mac-studio",
              sub: "LOCAL",
              level: "ok",
              local: true,
              contended: true,
              totalSeats: 3,
              lines: [
                { line: "alpha", seats: 2, working: 1, blocked: 0 },
                { line: "beta", seats: 1, working: 0, blocked: 1 },
              ],
            },
          ],
          quotas: [],
        },
        offsets: new Map(),
        focusKey: null,
        onPositionsChange: (m) => savedLog.push(new Map(m)),
        onFocusChange: () => {},
        onSelectLine: () => {},
        onQuickDispatchLine: () => {},
      });

      const svg = stage.children[0];
      assert.ok(svg !== undefined && svg.tag === "svg");
      // Cached seamless 180x180 pure-SVG film-grain pattern & single-clip borderless surfaces
      const grainPat = dom.findAll(
        svg,
        (n) => n.tag === "pattern" && n.attrs["id"] === "c-grain-tile",
      )[0];
      assert.ok(grainPat !== undefined, "cached SVG film-grain pattern must be mounted");
      const surfaces = dom.findAll(svg, (n) => n.attrs["data-pebble-surface"] !== undefined);
      assert.equal(surfaces.length, 2);
      assert.ok(
        surfaces.every((s) => (s.attrs["clip-path"] ?? "").startsWith("url(#c-pclip-")),
        "every pebble surface must clip through a single silhouette path (zero anti-alias fringe)",
      );
      const grainRects = dom.findAll(svg, (n) => n.attrs["class"] === "c-pebble-grain");
      assert.equal(grainRects.length, 2);
      assert.ok(grainRects.every((r) => r.attrs["fill"] === "url(#c-grain-tile)"));

      // Resource card drag translates the card and persists `res:<id>` coordinates
      const resEl = dom.findAll(svg, (n) => n.attrs["data-cosmos-res"] === "dev:mac")[0];
      assert.ok(resEl !== undefined);
      (svg as unknown as Record<string, unknown>)["getBoundingClientRect"] = () => ({
        left: 0,
        top: 0,
        width: 1200,
        height: 620,
      });
      resEl.listeners["pointerdown"]?.[0]?.({
        button: 0,
        pointerId: 1,
        clientX: 600,
        clientY: 500,
        preventDefault: () => {},
        stopPropagation: () => {},
      } as never);
      resEl.listeners["pointermove"]?.[0]?.({
        pointerId: 1,
        pointerType: "mouse",
        buttons: 1,
        clientX: 680,
        clientY: 460,
      } as never);
      resEl.listeners["pointerup"]?.[0]?.({ pointerId: 1 } as never);
      assert.ok(savedLog.length >= 1, "dragging resource card must persist updated position");
      assert.ok(savedLog[savedLog.length - 1]?.has("res:dev:mac"));
      assert.ok((resEl.attrs["transform"] ?? "").startsWith("translate("));
    } finally {
      dom.restore();
    }
  });

  it("constellation renders 3-tier seat-arc interiors (zero circle seat dots, distinct non-color state shapes, busy-count parity with working arcs), splits failed/blocked badges, omits fake progress arcs, respects prefers-reduced-motion, and keeps near/at tethers styled at rest", () => {
    const dom = installFakeDom(["cosmos-viewport", "cosmos-stage", "cosmos-tooltip"]);
    const g = globalThis as Record<string, unknown>;
    const prevMatchMedia = g["window"]
      ? (g["window"] as Record<string, unknown>)["matchMedia"]
      : undefined;
    const prevRaf = g["requestAnimationFrame"];
    try {
      const vp = dom.el("cosmos-viewport") as unknown as Record<string, unknown>;
      const stage = dom.el("cosmos-stage");
      const tip = dom.el("cosmos-tooltip") as unknown as Record<string, unknown>;
      vp["clientWidth"] = 1470;
      vp["clientHeight"] = 760;
      vp["getBoundingClientRect"] = () => ({ left: 0, top: 0, width: 1470, height: 760 });
      tip["style"] = {};
      tip["offsetWidth"] = 220;
      tip["offsetHeight"] = 52;

      // Tier 3 island (12 seats -> dual concentric rings): 1 failed, 2 blocked, 1 working, 1 starting (waiting), 7 idle
      const fleetSeats = [
        { seat: "hub", state: "working" },
        { seat: "mia-docs", state: "starting" },
        { seat: "qa", state: "blocked", waiting_for: "review" },
        ...Array.from({ length: 7 }, (_, i) => ({
          seat: `idle-${String(i).padStart(2, "0")}`,
          state: "idle",
        })),
        { seat: "late-blk-1", state: "blocked" },
        { seat: "late-fail-1", state: "failed" },
      ];
      // Tier 2 island: 5 seats (single glowing arc ring)
      const midSeats = [
        { seat: "lead", state: "working" },
        { seat: "a", state: "idle" },
        { seat: "b", state: "idle" },
        { seat: "c", state: "blocked" },
        { seat: "d", state: "idle" },
      ];

      let rafCount = 0;
      (globalThis as Record<string, unknown>)["requestAnimationFrame"] = () => {
        rafCount += 1;
        return rafCount;
      };
      const win = (globalThis as Record<string, unknown>)["window"] as Record<string, unknown>;
      win["matchMedia"] = (q: string) => ({
        matches: q.includes("prefers-reduced-motion"),
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
      });

      renderConstellationCosmos({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: vp as never,
        stageEl: stage as never,
        tooltipEl: tip as never,
        currentLine: "fleet",
        islands: [
          {
            line: "fleet",
            mode: "star",
            team: false,
            hubName: "hub",
            seats: fleetSeats,
            blockedCount: 3,
            workingCount: 1,
            waitCount: 0,
            doneTasks: 2,
            totalTasks: 5,
          },
          {
            line: "mid",
            mode: "star",
            team: false,
            hubName: "lead",
            seats: midSeats,
            blockedCount: 1,
            workingCount: 1,
            waitCount: 0,
            doneTasks: 0,
            totalTasks: 0,
          },
          {
            line: "starter",
            mode: "mesh",
            team: false,
            hubName: null,
            seats: [{ seat: "a", state: "idle" }],
            blockedCount: 0,
            workingCount: 0,
            waitCount: 0,
            doneTasks: 0,
            totalTasks: 0,
          },
        ],
        resources: {
          devices: [],
          quotas: [
            {
              id: "quota:claude",
              kind: "quota",
              label: "claude",
              sub: "100%",
              observedLabel: "01:18",
              level: "at",
              usedPct: 100,
              host: "claude-code",
              contended: true,
              totalSeats: 18,
              lines: [
                { line: "fleet", seats: 12, working: 1, blocked: 3 },
                { line: "starter", seats: 1, working: 0, blocked: 0 },
              ],
            },
          ],
        },
        offsets: new Map(),
        focusKey: null,
        animateEnter: true,
        onFocusChange: () => {},
        onSelectLine: () => {},
        onQuickDispatchLine: () => {},
      });

      assert.equal(
        rafCount,
        0,
        "prefers-reduced-motion must settle synchronously without scheduling rAF drift",
      );

      const svg = stage.children[0];
      assert.ok(svg !== undefined);
      const fleetIsl = dom.findAll(svg, (n) => n.attrs["data-const-line"] === "fleet")[0];
      const midIsl = dom.findAll(svg, (n) => n.attrs["data-const-line"] === "mid")[0];
      const quietIsl = dom.findAll(svg, (n) => n.attrs["data-const-line"] === "starter")[0];
      assert.ok(fleetIsl !== undefined && midIsl !== undefined && quietIsl !== undefined);

      // Verify 3-tier seat-count classification and zero solid circle seat dots across all islands
      assert.equal(
        dom.findAll(fleetIsl, (n) => n.attrs["data-interior-tier"] === "3").length,
        1,
        "12-seat island renders Tier 3 dual concentric arc rings",
      );
      assert.equal(
        dom.findAll(midIsl, (n) => n.attrs["data-interior-tier"] === "2").length,
        1,
        "5-seat island renders Tier 2 single glowing arc ring",
      );
      assert.equal(
        dom.findAll(quietIsl, (n) => n.attrs["data-interior-tier"] === "1").length,
        1,
        "1-seat island renders Tier 1 airy star + crescent arc",
      );
      assert.equal(
        dom.findAll(svg, (n) => (n.attrs["class"] ?? "").includes("c-const-group")).length,
        0,
        "no unspec'd linked constellation groups are rendered",
      );

      // Zero solid circle seat dots inside any celestial interior (only center depth veil circle)
      for (const isl of [fleetIsl, midIsl, quietIsl]) {
        const celestial = dom.findAll(isl, (n) =>
          (n.attrs["class"] ?? "").includes("c-isl-celestial"),
        )[0];
        assert.ok(celestial !== undefined);
        const strayCircles = dom.findAll(
          celestial,
          (n) => n.tag === "circle" && !(n.attrs["class"] ?? "").includes("c-nebula-veil"),
        );
        assert.equal(
          strayCircles.length,
          0,
          "no solid circle seat dots inside star-island interior",
        );
        assert.ok(
          dom.findAll(celestial, (n) => (n.attrs["class"] ?? "").includes("c-star-glyph")).length >=
            1,
          "every island renders a 4-point sparkle star emblem",
        );
      }

      // Tier 3 (12 seats): urgency-sorted non-color shapes + starting rendered as dashed-arc (NOT solid-arc),
      // so working solid-arc count (1) matches "1 busy" in meta text 1:1
      const fleetArcs = dom.findAll(fleetIsl, (n) =>
        (n.attrs["class"] ?? "").includes("c-seat-arc"),
      );
      assert.equal(fleetArcs.length, 12, "all 12 seats render as arc/glyph slots");
      assert.equal(fleetArcs[0]?.attrs["data-seat-shape"], "cross", "failed seat sorts first as ×");
      assert.equal(
        fleetArcs[1]?.attrs["data-seat-shape"],
        "exclamation",
        "blocked seat sorts next as !",
      );
      assert.equal(
        fleetArcs[2]?.attrs["data-seat-shape"],
        "exclamation",
        "second blocked seat sorts next as !",
      );
      assert.equal(
        fleetArcs[3]?.attrs["data-seat-shape"],
        "solid-arc",
        "working seat renders as bold solid-arc with spark",
      );
      assert.equal(
        fleetArcs[4]?.attrs["data-seat-shape"],
        "dashed-arc",
        "starting seat renders as dashed-arc (waiting), never working",
      );
      assert.equal(
        fleetArcs.filter((n) => n.attrs["data-seat-shape"] === "solid-arc").length,
        1,
        "working arc count matches exactly 1 busy seat",
      );
      const fleetMetaText = dom.findAll(fleetIsl, (n) =>
        (n.attrs["class"] ?? "").includes("c-isl-meta"),
      )[0]?.textContent;
      assert.ok(
        fleetMetaText?.includes("1 busy"),
        `fleet meta must report 1 busy matching its 1 working arc, got: ${fleetMetaText}`,
      );

      // Tier 2 & Tier 1 arc counts + distinct working solid-arc vs blocked exclamation vs idle open-arc shapes
      const midArcs = dom.findAll(midIsl, (n) => (n.attrs["class"] ?? "").includes("c-seat-arc"));
      assert.equal(midArcs.length, 5, "Tier 2 renders 1 slot per seat");
      assert.equal(
        midArcs[0]?.attrs["data-seat-shape"],
        "exclamation",
        "blocked seat sorts first as exclamation",
      );
      assert.equal(
        midArcs[1]?.attrs["data-seat-shape"],
        "solid-arc",
        "working seat renders as solid-arc with spark",
      );
      assert.equal(
        midArcs[2]?.attrs["data-seat-shape"],
        "open-arc",
        "idle seat renders as open-arc",
      );
      assert.equal(
        dom.findAll(quietIsl, (n) => (n.attrs["class"] ?? "").includes("c-seat-arc")).length,
        1,
        "Tier 1 renders 1 side crescent arc for a 1-seat island",
      );
      const starterNameText = dom.findAll(quietIsl, (n) =>
        (n.attrs["class"] ?? "").includes("c-isl-name"),
      )[0]?.textContent;
      assert.equal(starterNameText, "starter", "starter name must not truncate to star…");

      // Split failed vs blocked badge
      const badgeEl = dom.findAll(fleetIsl, (n) => n.attrs["data-isl-badge"] !== undefined)[0];
      assert.equal(badgeEl?.attrs["data-isl-badge"], "1 failed · 2 blocked");

      // Real progress arc renders when totalTasks > 0, and is omitted when totalTasks === 0
      const fleetOrbit = dom.findAll(svg, (n) => n.attrs["data-pebble-orbit"] === "fleet")[0];
      const quietOrbit = dom.findAll(svg, (n) => n.attrs["data-pebble-orbit"] === "starter")[0];
      assert.equal(fleetOrbit?.attrs["data-has-progress"], "1");
      assert.equal(fleetOrbit?.attrs["visibility"], undefined);
      assert.equal(quietOrbit?.attrs["data-has-progress"], "0");
      assert.equal(quietOrbit?.attrs["visibility"], "hidden");
      const quietHi = quietOrbit
        ? dom.findAll(quietOrbit, (n) => n.attrs["class"] === "c-orbit-hi")[0]
        : undefined;
      assert.equal(quietHi?.attrs["d"], "", "no fake progress arc path when totalTasks === 0");

      // Hover under reduced motion must not wake rAF breathing
      fleetIsl.listeners["mouseenter"]?.[0]?.({} as never);
      fleetIsl.listeners["mouseleave"]?.[0]?.({} as never);
      assert.equal(rafCount, 0, "hover under prefers-reduced-motion must not schedule rAF");

      // Critical quota tethers carry is-crit class for rest visibility
      const critTethers = dom.findAll(
        svg,
        (n) =>
          (n.attrs["class"] ?? "").includes("c-tether") &&
          (n.attrs["class"] ?? "").includes("is-crit"),
      );
      assert.equal(critTethers.length, 2);
    } finally {
      const win = g["window"] as Record<string, unknown> | undefined;
      if (win !== undefined && prevMatchMedia !== undefined) win["matchMedia"] = prevMatchMedia;
      g["requestAnimationFrame"] = prevRaf;
      dom.restore();
    }
  });

  it("shows unreported with zero percentages and zero bars across overview, resource cards, and Ops when no quota source exists, and omits P1 on unprioritized blocked seats (#646)", () => {
    const dom = installFakeDom([
      "territory-viewport",
      "territory-graph",
      "canvas-minimap",
      "canvas-tooltip",
      "canvas-meta",
      "account-rail",
      "line-badges",
      "canvas-stage",
      "ctrl-clear-focus",
      "ctrl-reset-pos",
      "cosmos-viewport",
      "cosmos-stage",
      "cosmos-tooltip",
      "accounts",
    ]);
    try {
      const tvp = dom.el("territory-viewport") as unknown as Record<string, unknown>;
      tvp["clientWidth"] = 1200;
      tvp["getBoundingClientRect"] = () => ({ left: 0, top: 0, width: 1200, height: 600 });
      const cvp = dom.el("cosmos-viewport") as unknown as Record<string, unknown>;
      cvp["clientWidth"] = 1200;
      cvp["clientHeight"] = 600;
      cvp["getBoundingClientRect"] = () => ({ left: 0, top: 0, width: 1200, height: 600 });
      const tip = dom.el("cosmos-tooltip") as unknown as Record<string, unknown>;
      tip["style"] = {};
      tip["offsetWidth"] = 200;
      tip["offsetHeight"] = 48;

      const atSig: SeatSignals = {
        question: null,
        context: { state: "unknown", reason: "not_read" },
        background: { state: "unknown", reason: "not_read" },
        quota_level: "at",
      };
      const blockedSig: SeatSignals = {
        question: {
          kind: "permission",
          tool: "Bash",
          text: "Run command?",
          options: null,
          since: "2026-12-24T11:59:00Z",
        },
        context: { state: "unknown", reason: "not_read" },
        background: { state: "unknown", reason: "not_read" },
        quota_level: "ok",
      };
      const unknownSig: SeatSignals = {
        question: null,
        context: { state: "unknown", reason: "not_read" },
        background: { state: "unknown", reason: "not_read" },
        quota_level: "unknown",
      };

      const objs = new Map<string, Record<string, unknown>>([
        [
          "hub",
          {
            seat: "hub",
            user: "alice",
            host: "claude-code",
            account: "~/.claude-work",
            state: "working",
            instance: "i0",
            signals: atSig,
          },
        ],
        [
          "s1",
          {
            seat: "s1",
            user: "alice",
            host: "claude-code",
            account: "~/.claude-work",
            state: "blocked",
            instance: "i1",
            signals: blockedSig,
          },
        ],
        [
          "s2",
          {
            seat: "s2",
            user: "alice",
            host: "dsh",
            account: "~/.dsh",
            state: "idle",
            instance: "i2",
            signals: unknownSig,
          },
        ],
        [
          "s3",
          {
            seat: "s3",
            user: "alice",
            host: "codex",
            account: null,
            state: "idle",
            instance: "i3",
            signals: unknownSig,
          },
        ],
        [
          "s4",
          {
            seat: "s4",
            user: "alice",
            host: "claude-code",
            account: "~/.claude-work",
            state: "idle",
            instance: "i4",
            signals: unknownSig,
          },
        ],
        [
          "s5",
          {
            seat: "s5",
            user: "alice",
            host: "claude-code",
            account: "~/.claude-work",
            state: "idle",
            instance: "i5",
            signals: unknownSig,
          },
        ],
      ]);

      // --- A. Without any local.status.accounts[].quota source ---
      renderTerritoryCanvas({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: tvp as never,
        graphHost: dom.el("territory-graph") as never,
        minimapEl: dom.el("canvas-minimap") as never,
        tooltipEl: dom.el("canvas-tooltip") as never,
        metaEl: dom.el("canvas-meta") as never,
        accountRailEl: dom.el("account-rail") as never,
        lineBadgesEl: dom.el("line-badges") as never,
        clearFocusBtn: dom.el("ctrl-clear-focus") as never,
        resetPosBtn: dom.el("ctrl-reset-pos") as never,
        objects: objs,
        line: "alpha",
        rules: { version: 2, star: { hub: "hub" } },
        messages: new Map(),
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "mac-mini",
        me: "alice",
        localAccounts: [],
        lens: "flow",
        permActor: "__person__",
        permDryVerdict: null,
        showRules: false,
        activeOnly: false,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: null,
        highlightAccount: null,
        expandedPools: new Set(),
        collabVisibility: new Map(),
        nodeOffsets: new Map(),
        getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
        onPanToSvg: () => {},
        onInteractionChange: () => {},
        onOffsetsChanged: () => {},
        onSelectSeat: () => {},
        onClickOperator: () => {},
        onSelectPermActor: () => {},
        onInspectAirlock: () => {},
        onToggleNodeSelect: () => {},
        onPortConnect: () => {},
        onTogglePool: () => {},
        onToggleCollabVis: () => {},
        onHoverAccount: () => {},
        onClickAccount: () => {},
      });

      const rail = dom.el("account-rail");
      const railText = dom
        .findAll(rail, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(
        railText.includes("quota reached"),
        `overview rail must show level in words for quota_level=at without percentage, got: ${railText}`,
      );
      assert.ok(
        railText.includes("unreported"),
        `overview rail must say unreported for quota_level=unknown, got: ${railText}`,
      );
      assert.equal(
        /\d+%/.test(railText),
        false,
        `overview rail must show zero percentage digits without a source, got: ${railText}`,
      );
      assert.equal(
        dom.findAll(rail, (n) => n.className.includes("ar-meter")).length,
        0,
        "overview rail must render zero bars when unreported",
      );
      assert.equal(
        railText.includes("~/.codex"),
        false,
        "overview rail must not fabricate ~/.codex for unknown account",
      );

      // Unprioritized blocked seat stays in place on the board without a P1 tag
      const graphTexts = dom
        .findAll(dom.el("territory-graph"), (n) => n.tag === "text")
        .map((n) => n.textContent);
      assert.equal(
        graphTexts.includes("P1"),
        false,
        `unprioritized blocked seat must not render P1 tag, got: ${JSON.stringify(graphTexts)}`,
      );

      // Star-Island resource cards with no quota source: at-level says "quota reached", unknown says "unreported", 0 percentages, 0 bars
      const resNoSource = sharedResourceGraph(
        [{ line: "alpha", objects: objs }],
        "mac-mini",
        "alice",
        [],
      );
      renderConstellationCosmos({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: cvp as never,
        stageEl: dom.el("cosmos-stage") as never,
        tooltipEl: tip as never,
        currentLine: "alpha",
        islands: [
          {
            line: "alpha",
            mode: "star",
            team: false,
            hubName: "hub",
            seats: [...objs.values()],
            blockedCount: 1,
            workingCount: 1,
            waitCount: 0,
            doneTasks: 0,
            totalTasks: 0,
          },
        ],
        resources: resNoSource,
        offsets: new Map(),
        focusKey: null,
        onFocusChange: () => {},
        onSelectLine: () => {},
        onQuickDispatchLine: () => {},
      });
      const cosmosSvg = dom.el("cosmos-stage").children[0];
      assert.ok(cosmosSvg !== undefined);
      const quotaCards = dom.findAll(cosmosSvg, (n) =>
        (n.attrs["data-cosmos-res"] ?? "").startsWith("quota:"),
      );
      assert.ok(quotaCards.length >= 2);
      const atCard = dom.findAll(
        cosmosSvg,
        (n) => n.attrs["data-cosmos-res"] === "quota:claude-code|~/.claude-work",
      )[0];
      const unkCard = dom.findAll(
        cosmosSvg,
        (n) => n.attrs["data-cosmos-res"] === "quota:dsh|~/.dsh",
      )[0];
      assert.ok(atCard !== undefined && unkCard !== undefined);
      const atCardText = dom
        .findAll(atCard, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(
        atCardText.includes("quota reached") && !atCardText.includes("unreported"),
        `level-only at card must say "quota reached" (never "unreported"), got: ${atCardText}`,
      );
      const unkCardText = dom
        .findAll(unkCard, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(
        unkCardText.includes("unreported"),
        `unknown card must say unreported, got: ${unkCardText}`,
      );
      for (const qc of quotaCards) {
        const cardText = dom
          .findAll(qc, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.equal(
          /\d+%/.test(cardText),
          false,
          `resource card must show zero percentages without source, got: ${cardText}`,
        );
        assert.equal(
          dom.findAll(
            qc,
            (n) =>
              (n.attrs["class"] ?? "").includes("t-ctx-track") ||
              (n.attrs["class"] ?? "").includes("t-ctx-fill"),
          ).length,
          0,
          "resource card must render zero bars when no percentage exists",
        );
      }
      // Hovering level-only at card must NOT produce contradictory "unreported · quota reached" tooltip
      atCard.listeners["mouseenter"]?.[0]?.({});
      const atTipText = dom
        .findAll(dom.el("cosmos-tooltip"), () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(
        atTipText.includes("quota reached") && !atTipText.includes("unreported"),
        `tooltip must not contradict itself, got: ${atTipText}`,
      );

      // Ops accounts rack with no quota source
      const opsPage = {
        line: "alpha",
        rawAccountsList: [
          {
            host: "claude-code",
            config_dir: "~/.claude-work",
            default: true,
            hook: "installed",
            sessions: "2",
          },
          {
            host: "codex",
            config_dir: "~/.codex",
            default: false,
            hook: "installed",
            sessions: "1",
          },
          { host: "dsh", config_dir: "~/.dsh", default: false, hook: "installed", sessions: "1" },
        ],
        localRawStatus: { adapters: [], accounts: [] as AccountStatus[] },
      };
      const ops = createOpsViewController({
        page: opsPage as never,
        el: dom.el as never,
        ask: (async () => ({ ok: true as const, result: [] })) as never,
        showError: () => {},
        showReceipt: () => {},
        draw: () => {},
      });
      ops.renderAccountsRack();
      const opsQuotaTags = dom.findAll(
        dom.el("accounts"),
        (n) => n.attrs["data-acct-quota"] === "1",
      );
      assert.equal(opsQuotaTags.length, 3);
      for (const tag of opsQuotaTags) {
        assert.equal(tag.textContent, "unreported");
        assert.equal(/\d+%/.test(tag.textContent), false);
      }

      // --- B. With real local.status.accounts[].quota telemetry (known + absolute time, limited + absolute time, unknown) ---
      const now = Date.now();
      const workObsIso = new Date(now - 5 * 60_000).toISOString();
      const limSinceIso = new Date(now - 12 * 60_000).toISOString();
      const workObsTime = formatQuotaObservedAt(workObsIso, now);
      const limSinceTime = formatQuotaObservedAt(limSinceIso, now);
      const liveAccounts: AccountStatus[] = [
        {
          account_ref: "ref_work",
          host: "claude-code",
          account_label: "~/.claude-work",
          config_dir: "~/.claude-work",
          quota: {
            state: "known",
            level: "ok",
            source: "statusline",
            observed_at: workObsIso,
            windows: [{ group: null, name: "five_hour", used_percent: 62, resets_at: null }],
          },
        },
        {
          account_ref: "ref_codex",
          host: "codex",
          account_label: "~/.codex",
          config_dir: "~/.codex",
          quota: {
            state: "limited",
            since: limSinceIso,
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

      opsPage.localRawStatus = { adapters: [], accounts: liveAccounts };
      ops.renderAccountsRack();
      const liveOpsTexts = dom
        .findAll(dom.el("accounts"), (n) => n.attrs["data-acct-quota"] === "1")
        .map((n) => n.textContent);
      assert.ok(
        liveOpsTexts.includes(`62% · ${workObsTime}`),
        `Ops must show real % and absolute time, got: ${JSON.stringify(liveOpsTexts)}`,
      );
      assert.ok(
        liveOpsTexts.includes(`limited · ${limSinceTime}`),
        `Ops must show limited + absolute time without fake 100%, got: ${JSON.stringify(liveOpsTexts)}`,
      );
      assert.ok(
        liveOpsTexts.includes("unreported"),
        `Ops must show unreported for unknown host, got: ${JSON.stringify(liveOpsTexts)}`,
      );

      renderTerritoryCanvas({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: tvp as never,
        graphHost: dom.el("territory-graph") as never,
        minimapEl: dom.el("canvas-minimap") as never,
        tooltipEl: dom.el("canvas-tooltip") as never,
        metaEl: dom.el("canvas-meta") as never,
        accountRailEl: dom.el("account-rail") as never,
        lineBadgesEl: dom.el("line-badges") as never,
        clearFocusBtn: dom.el("ctrl-clear-focus") as never,
        resetPosBtn: dom.el("ctrl-reset-pos") as never,
        objects: objs,
        line: "alpha",
        rules: { version: 2, star: { hub: "hub" } },
        messages: new Map(),
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "mac-mini",
        me: "alice",
        localAccounts: liveAccounts as never,
        lens: "flow",
        permActor: "__person__",
        permDryVerdict: null,
        showRules: false,
        activeOnly: false,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: null,
        highlightAccount: null,
        expandedPools: new Set(),
        collabVisibility: new Map(),
        nodeOffsets: new Map(),
        getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
        onPanToSvg: () => {},
        onInteractionChange: () => {},
        onOffsetsChanged: () => {},
        onSelectSeat: () => {},
        onClickOperator: () => {},
        onSelectPermActor: () => {},
        onInspectAirlock: () => {},
        onToggleNodeSelect: () => {},
        onPortConnect: () => {},
        onTogglePool: () => {},
        onToggleCollabVis: () => {},
        onHoverAccount: () => {},
        onClickAccount: () => {},
      });
      const liveRailText = dom
        .findAll(rail, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(
        liveRailText.includes(`62% · ${workObsTime}`),
        `overview rail must render live 62% · ${workObsTime}, got: ${liveRailText}`,
      );
      assert.equal(
        dom.findAll(rail, (n) => n.className.includes("ar-meter")).length,
        1,
        "only the known account renders a bar",
      );

      // Star-Island resource cards with live AccountStatus[]: known renders 62% · HH:MM + bar, unknown renders unreported + 0 bars
      const resLive = sharedResourceGraph(
        [{ line: "alpha", objects: objs }],
        "mac-mini",
        "alice",
        liveAccounts as never,
        now,
      );
      renderConstellationCosmos({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: cvp as never,
        stageEl: dom.el("cosmos-stage") as never,
        tooltipEl: tip as never,
        currentLine: "alpha",
        islands: [
          {
            line: "alpha",
            mode: "star",
            team: false,
            hubName: "hub",
            seats: [...objs.values()],
            blockedCount: 1,
            workingCount: 1,
            waitCount: 0,
            doneTasks: 0,
            totalTasks: 0,
          },
        ],
        resources: resLive,
        offsets: new Map(),
        focusKey: null,
        onFocusChange: () => {},
        onSelectLine: () => {},
        onQuickDispatchLine: () => {},
      });
      const liveCosmosSvg = dom.el("cosmos-stage").children[0];
      assert.ok(liveCosmosSvg !== undefined);
      const knownCard = dom.findAll(
        liveCosmosSvg,
        (n) => n.attrs["data-cosmos-res"] === "quota:claude-code|~/.claude-work",
      )[0];
      const unknownCard = dom.findAll(
        liveCosmosSvg,
        (n) => n.attrs["data-cosmos-res"] === "quota:dsh|~/.dsh",
      )[0];
      assert.ok(knownCard !== undefined && unknownCard !== undefined);
      const knownCardText = dom
        .findAll(knownCard, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(
        knownCardText.includes(`62% · ${workObsTime}`),
        `known resource card must show 62% · ${workObsTime}, got: ${knownCardText}`,
      );
      assert.ok(
        dom.findAll(knownCard, (n) => (n.attrs["class"] ?? "").includes("t-ctx-fill")).length === 1,
        "known resource card renders its quota bar",
      );
      const unknownCardText = dom
        .findAll(unknownCard, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(unknownCardText.includes("unreported"));
      assert.equal(/\d+%/.test(unknownCardText), false);
      assert.equal(
        dom.findAll(unknownCard, (n) => (n.attrs["class"] ?? "").includes("t-ctx-fill")).length,
        0,
        "unknown resource card renders zero bar",
      );
    } finally {
      dom.restore();
    }
  });

  it("displays account_label on cards, chips, and Ops rows while keeping full paths in tooltips (#649)", async () => {
    const dom = installFakeDom([
      "territory-graph",
      "canvas-viewport",
      "canvas-minimap",
      "canvas-tooltip",
      "canvas-meta",
      "account-rail",
      "line-badges",
      "canvas-stage",
      "ctrl-clear-focus",
      "ctrl-reset-pos",
      "cosmos-viewport",
      "cosmos-stage",
      "cosmos-tooltip",
      "accounts",
    ]);
    try {
      const tvp = Object.assign(dom.el("canvas-viewport"), {
        clientWidth: 1100,
        clientHeight: 620,
      });
      const cvp = Object.assign(dom.el("cosmos-viewport"), {
        clientWidth: 1100,
        clientHeight: 620,
      });

      const now = Date.now();
      const obsIso = new Date(now - 3 * 60_000).toISOString();
      const workPath = "/Users/alice/.claude-work";
      const personalPath = "/Users/alice/.claude-personal";
      const liveAccounts: AccountStatus[] = [
        {
          account_ref: "ref_work",
          host: "claude-code",
          account_label: "work",
          config_dir: workPath,
          quota: {
            state: "known",
            level: "near",
            source: "statusline",
            observed_at: obsIso,
            windows: [{ group: null, name: "five_hour", used_percent: 82, resets_at: null }],
          },
        },
        {
          account_ref: "ref_personal",
          host: "claude-code",
          account_label: "personal",
          config_dir: personalPath,
          quota: {
            state: "known",
            level: "ok",
            source: "statusline",
            observed_at: obsIso,
            windows: [{ group: null, name: "five_hour", used_percent: 25, resets_at: null }],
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
            account: workPath,
            account_label: "work",
            account_ref: "ref_work",
            state: "working",
            instance: "i1",
          },
        ],
        [
          "s-personal",
          {
            seat: "s-personal",
            user: "alice",
            host: "claude-code",
            account: personalPath,
            account_label: "personal",
            account_ref: "ref_personal",
            state: "idle",
            instance: "i2",
          },
        ],
      ]);

      // 1. Overview #account-rail chips display "work" & "personal" (never "/Users/…") and keep full paths in title
      renderTerritoryCanvas({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: tvp as never,
        graphHost: dom.el("territory-graph") as never,
        minimapEl: dom.el("canvas-minimap") as never,
        tooltipEl: dom.el("canvas-tooltip") as never,
        metaEl: dom.el("canvas-meta") as never,
        accountRailEl: dom.el("account-rail") as never,
        lineBadgesEl: dom.el("line-badges") as never,
        clearFocusBtn: dom.el("ctrl-clear-focus") as never,
        resetPosBtn: dom.el("ctrl-reset-pos") as never,
        objects: objs,
        line: "alpha",
        rules: null,
        messages: new Map(),
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "mac-mini",
        me: "alice",
        localAccounts: liveAccounts as never,
        lens: "flow",
        permActor: "__person__",
        permDryVerdict: null,
        showRules: false,
        activeOnly: false,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: null,
        highlightAccount: null,
        expandedPools: new Set(),
        collabVisibility: new Map(),
        nodeOffsets: new Map(),
        getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
        onPanToSvg: () => {},
        onInteractionChange: () => {},
        onOffsetsChanged: () => {},
        onSelectSeat: () => {},
        onClickOperator: () => {},
        onSelectPermActor: () => {},
        onInspectAirlock: () => {},
        onToggleNodeSelect: () => {},
        onPortConnect: () => {},
        onTogglePool: () => {},
        onToggleCollabVis: () => {},
        onHoverAccount: () => {},
        onClickAccount: () => {},
      });
      const chips = dom.findAll(dom.el("account-rail"), (n) => n.className.includes("ar-chip"));
      assert.equal(chips.length, 2);
      const chipLabels = chips.map((c) => c.children[1]?.textContent ?? "");
      assert.deepEqual(chipLabels, ["work", "personal"]);
      assert.equal(
        chipLabels.some((s) => s.includes("/Users")),
        false,
      );
      assert.ok(
        chips[0]?.title.includes(workPath),
        `work chip tooltip must include full path: ${chips[0]?.title}`,
      );
      assert.ok(
        chips[1]?.title.includes(personalPath),
        `personal chip tooltip must include full path: ${chips[1]?.title}`,
      );

      // 2. Star-Island .c-res cards display "work" & "personal" and hover tooltip includes the full path
      const resLive = sharedResourceGraph(
        [{ line: "alpha", objects: objs }],
        "mac-mini",
        "alice",
        liveAccounts as never,
        now,
      );
      const cosmosTip = dom.el("cosmos-tooltip");
      renderConstellationCosmos({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: cvp as never,
        stageEl: dom.el("cosmos-stage") as never,
        tooltipEl: cosmosTip as never,
        currentLine: "alpha",
        islands: [
          {
            line: "alpha",
            mode: "mesh",
            team: false,
            hubName: null,
            seats: [...objs.values()],
            blockedCount: 0,
            workingCount: 1,
            waitCount: 0,
            doneTasks: 0,
            totalTasks: 0,
          },
        ],
        resources: resLive,
        offsets: new Map(),
        focusKey: null,
        onFocusChange: () => {},
        onSelectLine: () => {},
        onQuickDispatchLine: () => {},
      });
      const cosmosSvg = dom.el("cosmos-stage").children[0];
      assert.ok(cosmosSvg !== undefined);
      const workCard = dom.findAll(
        cosmosSvg,
        (n) => n.attrs["data-cosmos-res"] === "quota:claude-code|ref_work",
      )[0];
      const personalCard = dom.findAll(
        cosmosSvg,
        (n) => n.attrs["data-cosmos-res"] === "quota:claude-code|ref_personal",
      )[0];
      assert.ok(workCard !== undefined && personalCard !== undefined);
      const workCardName = dom.findAll(workCard, (n) => n.attrs["class"] === "c-res-name")[0];
      const personalCardName = dom.findAll(
        personalCard,
        (n) => n.attrs["class"] === "c-res-name",
      )[0];
      assert.equal(workCardName?.textContent, "work");
      assert.equal(personalCardName?.textContent, "personal");
      workCard.dispatch("mouseenter");
      const workTipText = dom
        .findAll(cosmosTip, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(
        workTipText.includes(workPath),
        `cosmos quota tooltip must include full path ${workPath}, got: ${workTipText}`,
      );
      personalCard.dispatch("mouseenter");
      const personalTipText = dom
        .findAll(cosmosTip, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(
        personalTipText.includes(personalPath),
        `cosmos quota tooltip must include full path ${personalPath}, got: ${personalTipText}`,
      );

      // 3. Ops #accounts rows display "work" & "personal" while row.title preserves full paths
      const opsPage = {
        line: "alpha",
        rawAccountsList: [
          {
            host: "claude-code",
            config_dir: workPath,
            default: true,
            hook: "installed",
            sessions: "listed",
            account_ref: "ref_work",
            label: "work",
          },
          {
            host: "claude-code",
            config_dir: personalPath,
            default: false,
            hook: "installed",
            sessions: "listed",
            account_ref: "ref_personal",
          },
        ],
        localRawStatus: { adapters: [], accounts: liveAccounts },
      };
      const opsCtrl = createOpsViewController({
        page: opsPage as never,
        el: dom.el as never,
        ask: (async () => ({ ok: true as const, result: [] })) as never,
        showError: () => {},
        showReceipt: () => {},
        draw: () => {},
      });
      opsCtrl.renderAccountsRack();
      const rows = dom.findAll(dom.el("accounts"), (n) => n.className === "acct-row-item");
      assert.equal(rows.length, 2);
      const rowLabels = rows.map(
        (r) => dom.findAll(r, (n) => n.className === "acct-dir")[0]?.textContent ?? "",
      );
      assert.deepEqual(rowLabels, ["work", "personal"]);
      assert.ok(rows[0]?.title.includes(workPath), `ops row title must include ${workPath}`);
      assert.ok(
        rows[1]?.title.includes(personalPath),
        `ops row title must include ${personalPath}`,
      );
    } finally {
      dom.restore();
    }
  });

  it("renders <label> · <device> for remote accounts alongside same-named local accounts and floors 99.6% context in attention card and drawer (#650)", async () => {
    const dom = installFakeDom([
      "territory-graph",
      "canvas-viewport",
      "canvas-minimap",
      "canvas-tooltip",
      "canvas-meta",
      "account-rail",
      "line-badges",
      "canvas-stage",
      "ctrl-clear-focus",
      "ctrl-reset-pos",
      "cosmos-viewport",
      "cosmos-stage",
      "cosmos-tooltip",
      "seat-drawer",
      "drawer-backdrop",
      "drawer-host-ic",
      "drawer-seat-name",
      "drawer-seat-state",
      "drawer-seat-sub",
      "drawer-actions",
      "drawer-question-sec",
      "drawer-health-sec",
      "drawer-bg-sec",
      "drawer-steps-sec",
      "drawer-steps",
      "drawer-result-sec",
      "drawer-detail",
      "drawer-ephemeral-sec",
      "drawer-compose-input",
      "drawer-compose-send",
      "drawer-compose-attach",
      "drawer-compose-now",
      "drawer-compose-hint",
      "drawer-queue",
      "drawer-queue-cnt",
      "drawer-tab-overview",
      "drawer-tab-transcript",
      "drawer-overview-pane",
      "drawer-transcript-pane",
      "drawer-tx-list",
      "drawer-tx-notice",
      "drawer-tx-badge",
      "drawer-tx-scope",
      "triage-dock",
    ]);
    try {
      const tvp = Object.assign(dom.el("canvas-viewport"), {
        clientWidth: 1100,
        clientHeight: 620,
      });
      const cvp = Object.assign(dom.el("cosmos-viewport"), {
        clientWidth: 1100,
        clientHeight: 620,
      });
      const now = Date.now();
      const obsIso = new Date(now - 2 * 60_000).toISOString();
      const workPath = "/Users/alice/.claude-work";
      const personalPath = "/Users/alice/.claude-personal";
      const localAccounts: AccountStatus[] = [
        {
          account_ref: "ref_local_work",
          host: "claude-code",
          account_label: "work",
          config_dir: workPath,
          quota: {
            state: "known",
            level: "ok",
            source: "statusline",
            observed_at: obsIso,
            windows: [{ group: null, name: "five_hour", used_percent: 42, resets_at: null }],
          },
        },
        {
          account_ref: "ref_local_personal",
          host: "claude-code",
          account_label: "personal",
          config_dir: personalPath,
          quota: {
            state: "known",
            level: "ok",
            source: "statusline",
            observed_at: obsIso,
            windows: [{ group: null, name: "five_hour", used_percent: 18, resets_at: null }],
          },
        },
      ];
      const remoteAccounts: RemoteAccount[] = [
        {
          account_ref: "ref_laptop_work",
          host: "claude-code",
          account_label: "work",
          device_name: "laptop",
          quota: {
            state: "known",
            level: "near",
            source: "statusline",
            observed_at: obsIso,
            windows: [{ group: null, name: "five_hour", used_percent: 81, resets_at: null }],
          },
        },
      ];
      const combinedAccounts = [...localAccounts, ...remoteAccounts];

      const ctx996: SeatSignals = {
        question: null,
        context: {
          state: "known",
          used_percent: 99.6,
          window_tokens: 200_000,
          source: "statusline",
          observed_at: obsIso,
        },
        background: { state: "unknown", reason: "not_read" },
        quota_level: "ok",
      };
      const objs = new Map<string, Record<string, unknown>>([
        [
          "hub",
          {
            seat: "hub",
            user: "alice",
            host: "claude-code",
            account: workPath,
            account_label: "work",
            account_ref: "ref_local_work",
            state: "idle",
            instance: "i0",
          },
        ],
        [
          "s-near-full",
          {
            seat: "s-near-full",
            user: "alice",
            host: "claude-code",
            account: workPath,
            account_label: "work",
            account_ref: "ref_local_work",
            state: "working",
            instance: "i1",
            signals: ctx996,
          },
        ],
        [
          "s-personal",
          {
            seat: "s-personal",
            user: "alice",
            host: "claude-code",
            account: personalPath,
            account_label: "personal",
            account_ref: "ref_local_personal",
            state: "idle",
            instance: "i2",
          },
        ],
        [
          "s-remote",
          {
            seat: "s-remote",
            user: "alice",
            host: null,
            device_name: "laptop",
            account: null,
            account_label: null,
            account_ref: "ref_laptop_work",
            state: "working",
            instance: "laptop.1",
          },
        ],
        [
          "s-idle-a",
          {
            seat: "s-idle-a",
            user: "alice",
            host: "claude-code",
            account: personalPath,
            account_label: "personal",
            account_ref: "ref_local_personal",
            state: "idle",
            instance: "i4",
          },
        ],
        [
          "s-idle-b",
          {
            seat: "s-idle-b",
            user: "alice",
            host: "claude-code",
            account: personalPath,
            account_label: "personal",
            account_ref: "ref_local_personal",
            state: "idle",
            instance: "i5",
          },
        ],
      ]);

      // 1. Overview #account-rail distinguishes "work · laptop" (81%) from local "work" (42%) & "personal" (18%)
      //    and in-place board card displays 99% (never 100%) for 99.6% context
      renderTerritoryCanvas({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: tvp as never,
        graphHost: dom.el("territory-graph") as never,
        minimapEl: dom.el("canvas-minimap") as never,
        tooltipEl: dom.el("canvas-tooltip") as never,
        metaEl: dom.el("canvas-meta") as never,
        accountRailEl: dom.el("account-rail") as never,
        lineBadgesEl: dom.el("line-badges") as never,
        clearFocusBtn: dom.el("ctrl-clear-focus") as never,
        resetPosBtn: dom.el("ctrl-reset-pos") as never,
        objects: objs,
        line: "alpha",
        rules: { version: 2, star: { hub: "hub" } },
        messages: new Map(),
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "desktop",
        me: "alice",
        localAccounts: combinedAccounts as never,
        lens: "flow",
        permActor: "__person__",
        permDryVerdict: null,
        showRules: false,
        activeOnly: false,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: null,
        highlightAccount: null,
        expandedPools: new Set(),
        collabVisibility: new Map(),
        nodeOffsets: new Map(),
        getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
        onPanToSvg: () => {},
        onInteractionChange: () => {},
        onOffsetsChanged: () => {},
        onSelectSeat: () => {},
        onClickOperator: () => {},
        onSelectPermActor: () => {},
        onInspectAirlock: () => {},
        onToggleNodeSelect: () => {},
        onPortConnect: () => {},
        onTogglePool: () => {},
        onToggleCollabVis: () => {},
        onHoverAccount: () => {},
        onClickAccount: () => {},
      });
      const chips = dom.findAll(dom.el("account-rail"), (n) => n.className.includes("ar-chip"));
      assert.equal(chips.length, 3);
      const chipMap = new Map(
        chips.map((c) => [
          c.children[1]?.textContent ?? "",
          {
            quota: dom.findAll(c, (n) => n.className.includes("ar-quota"))[0]?.textContent ?? "",
            title: c.title,
          },
        ]),
      );
      assert.ok(chipMap.get("work · laptop")?.quota.includes("81%"));
      assert.ok(chipMap.get("work")?.quota.includes("42%"));
      assert.ok(chipMap.get("work")?.title.includes(workPath));
      assert.ok(chipMap.get("personal")?.quota.includes("18%"));
      assert.ok(chipMap.get("personal")?.title.includes(personalPath));

      const ctxNode = dom.findAll(
        dom.el("territory-graph"),
        (n) => n.attrs["data-seat"] === "s-near-full",
      )[0];
      assert.ok(ctxNode !== undefined, "s-near-full must stay in place as a board card");
      const ctxTexts = dom.findAll(ctxNode, (n) => n.tag === "text").map((n) => n.textContent);
      assert.ok(
        ctxTexts.some((t) => t.includes("99%")),
        `in-place board card must show 99% for 99.6% context, got: ${JSON.stringify(ctxTexts)}`,
      );
      assert.equal(
        ctxTexts.some((t) => t.includes("100%")),
        false,
      );

      // 2. Star-Island .c-res cards show "work · laptop", "work", and "personal" untruncated
      const resLive = sharedResourceGraph(
        [{ line: "alpha", objects: objs }],
        "desktop",
        "alice",
        combinedAccounts as never,
        now,
      );
      renderConstellationCosmos({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: cvp as never,
        stageEl: dom.el("cosmos-stage") as never,
        tooltipEl: dom.el("cosmos-tooltip") as never,
        currentLine: "alpha",
        islands: [
          {
            line: "alpha",
            mode: "star",
            team: false,
            hubName: "hub",
            seats: [...objs.values()],
            blockedCount: 0,
            workingCount: 2,
            waitCount: 0,
            doneTasks: 0,
            totalTasks: 0,
          },
        ],
        resources: resLive,
        offsets: new Map(),
        focusKey: null,
        onFocusChange: () => {},
        onSelectLine: () => {},
        onQuickDispatchLine: () => {},
      });
      const cosmosSvg = dom.el("cosmos-stage").children[0];
      assert.ok(cosmosSvg !== undefined);
      const remoteCard = dom.findAll(
        cosmosSvg,
        (n) => n.attrs["data-cosmos-res"] === "quota:claude-code|ref_laptop_work",
      )[0];
      assert.ok(remoteCard !== undefined);
      assert.equal(
        dom.findAll(remoteCard, (n) => n.attrs["class"] === "c-res-name")[0]?.textContent,
        "work · laptop",
      );

      // 3. Seat Drawer renders "Context 99% · critical" for 99.6% context (never 100%)
      const drawerPage: Record<string, unknown> = {
        line: "alpha",
        connected: false,
        nextId: 1,
        me: "alice",
        localDevice: "desktop",
        status: { objects: objs },
        allLines: new Map(),
        queueSeat: null,
        queueLine: null,
        drawerTab: "overview",
        triageOpen: false,
        transcriptId: null,
        transcriptSeat: null,
        transcriptEntries: [],
        transcriptError: null,
        transcriptFilter: "chat",
        queueTickets: { begin: () => 1, current: () => true },
      };
      const drawerCtrl = createSeatDrawerController({
        page: drawerPage as never,
        el: dom.el as never,
        ask: (async () => ({ ok: true as const, result: [] })) as never,
        sendWs: () => false,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        copyText: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        draw: () => {},
      });
      drawerCtrl.openSeatDrawer("s-near-full");
      await new Promise((r) => setTimeout(r, 0));
      const healthText = dom
        .findAll(dom.el("drawer-health-sec"), () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(
        healthText.includes("Context 99%"),
        `seat drawer must display Context 99% for 99.6%, got: ${healthText}`,
      );
      assert.equal(healthText.includes("100%"), false);
    } finally {
      dom.restore();
    }
  });

  it("holds dragged pebble place under neighbor overlap, orders successive drags by recency, and ignores spurious mouse lostpointercapture (#658)", () => {
    const dom = installFakeDom(["cosmos-viewport", "cosmos-stage", "cosmos-tooltip"]);
    const g = globalThis as Record<string, unknown>;
    const win = g["window"] as Record<string, unknown>;
    const prevMatchMedia = win["matchMedia"];
    try {
      // Reduced motion runs synchronous settle steps on drag move & release, making drift assertions deterministic.
      win["matchMedia"] = (q: string) => ({
        matches: q.includes("prefers-reduced-motion"),
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
      });
      const vp = dom.el("cosmos-viewport") as unknown as Record<string, unknown>;
      const stage = dom.el("cosmos-stage");
      const tip = dom.el("cosmos-tooltip") as unknown as Record<string, unknown>;
      vp["clientWidth"] = 1200;
      vp["clientHeight"] = 620;
      vp["getBoundingClientRect"] = () => ({ left: 0, top: 0, width: 1200, height: 620 });
      tip["style"] = {};
      tip["offsetWidth"] = 200;
      tip["offsetHeight"] = 48;

      const savedLog: Map<string, { x: number; y: number }>[] = [];
      renderConstellationCosmos({
        doc: g["document"] as never,
        viewportEl: vp as never,
        stageEl: stage as never,
        tooltipEl: tip as never,
        currentLine: "alpha",
        islands: [
          {
            line: "alpha",
            mode: "star",
            team: false,
            hubName: "hub",
            seats: [
              { seat: "hub", state: "working" },
              { seat: "ui", state: "idle" },
            ],
            blockedCount: 0,
            workingCount: 1,
            waitCount: 0,
            doneTasks: 1,
            totalTasks: 2,
          },
          {
            line: "beta",
            mode: "mesh",
            team: false,
            hubName: null,
            seats: [{ seat: "qa", state: "idle" }],
            blockedCount: 0,
            workingCount: 0,
            waitCount: 0,
            doneTasks: 0,
            totalTasks: 0,
          },
        ],
        resources: {
          devices: [
            {
              id: "dev:mac",
              kind: "device",
              label: "mac-studio",
              sub: "LOCAL",
              level: "ok",
              local: true,
              contended: true,
              totalSeats: 3,
              lines: [
                { line: "alpha", seats: 2, working: 1, blocked: 0 },
                { line: "beta", seats: 1, working: 0, blocked: 0 },
              ],
            },
          ],
          quotas: [],
        },
        offsets: new Map(),
        focusKey: null,
        onPositionsChange: (m) => savedLog.push(new Map(m)),
        onFocusChange: () => {},
        onSelectLine: () => {},
        onQuickDispatchLine: () => {},
      });

      const svg = stage.children[0];
      assert.ok(svg !== undefined && svg.tag === "svg");
      (svg as unknown as Record<string, unknown>)["getBoundingClientRect"] = () => ({
        left: 0,
        top: 0,
        width: 1200,
        height: 620,
      });

      const alphaEl = dom.findAll(svg, (n) => n.attrs["data-const-line"] === "alpha")[0];
      const betaEl = dom.findAll(svg, (n) => n.attrs["data-const-line"] === "beta")[0];
      const resEl = dom.findAll(svg, (n) => n.attrs["data-cosmos-res"] === "dev:mac")[0];
      const alphaPaint = dom.findAll(svg, (n) => n.attrs["data-pebble-surface"] === "alpha")[0]
        ?.children[0];
      const betaPaint = dom.findAll(svg, (n) => n.attrs["data-pebble-surface"] === "beta")[0]
        ?.children[0];
      assert.ok(alphaEl && betaEl && resEl && alphaPaint && betaPaint);

      const parsePos = (el: { attrs: Record<string, string> }) => {
        const m = (el.attrs["transform"] ?? "").match(/translate\(([-\d.]+) ([-\d.]+)\)/);
        assert.ok(m !== null, `missing translate transform: ${el.attrs["transform"]}`);
        return { x: Number(m[1]), y: Number(m[2]) };
      };

      // 1. Drag alpha directly onto beta; spurious lostpointercapture with buttons===1 must NOT abort drag.
      const a0 = parsePos(alphaPaint);
      const b0 = parsePos(betaPaint);
      alphaEl.listeners["pointerdown"]?.[0]?.({
        button: 0,
        pointerId: 7,
        target: null,
        clientX: a0.x,
        clientY: a0.y,
        preventDefault: () => {},
        stopPropagation: () => {},
      } as never);
      alphaEl.listeners["pointermove"]?.[0]?.({
        pointerId: 7,
        pointerType: "mouse",
        buttons: 1,
        clientX: (a0.x + b0.x) / 2,
        clientY: b0.y,
      } as never);
      alphaEl.listeners["lostpointercapture"]?.[0]?.({
        pointerId: 7,
        pointerType: "mouse",
        buttons: 1,
      } as never);
      alphaEl.listeners["pointermove"]?.[0]?.({
        pointerId: 7,
        pointerType: "mouse",
        buttons: 1,
        clientX: b0.x,
        clientY: b0.y,
      } as never);
      alphaEl.listeners["pointerup"]?.[0]?.({ pointerId: 7 } as never);

      const a1 = parsePos(alphaPaint);
      const b1 = parsePos(betaPaint);
      assert.ok(Math.abs(a1.x - b0.x) <= 0.2, `alpha must hold dropped X (${a1.x} vs ${b0.x})`);
      assert.ok(Math.abs(a1.y - b0.y) <= 0.2, `alpha must hold dropped Y (${a1.y} vs ${b0.y})`);
      assert.ok(Math.hypot(b1.x - a1.x, b1.y - a1.y) > 40, "beta must make way for dragged alpha");

      // 2. Genuine lostpointercapture (buttons===0) still cancels an in-progress drag without persisting.
      const savesBeforeCancel = savedLog.length;
      betaEl.listeners["pointerdown"]?.[0]?.({
        button: 0,
        pointerId: 8,
        target: null,
        clientX: b1.x,
        clientY: b1.y,
        preventDefault: () => {},
        stopPropagation: () => {},
      } as never);
      betaEl.listeners["lostpointercapture"]?.[0]?.({
        pointerId: 8,
        pointerType: "mouse",
        buttons: 0,
      } as never);
      betaEl.listeners["pointermove"]?.[0]?.({
        pointerId: 8,
        pointerType: "mouse",
        buttons: 1,
        clientX: b1.x + 80,
        clientY: b1.y,
      } as never);
      betaEl.listeners["pointerup"]?.[0]?.({ pointerId: 8 } as never);
      assert.equal(savedLog.length, savesBeforeCancel, "real lostpointercapture must cancel drag");

      // 3. Dragging beta back onto alpha gives beta higher recency priority: beta holds, alpha yields.
      betaEl.listeners["pointerdown"]?.[0]?.({
        button: 0,
        pointerId: 9,
        target: null,
        clientX: b1.x,
        clientY: b1.y,
        preventDefault: () => {},
        stopPropagation: () => {},
      } as never);
      betaEl.listeners["pointermove"]?.[0]?.({
        pointerId: 9,
        pointerType: "mouse",
        buttons: 1,
        clientX: a1.x,
        clientY: a1.y,
      } as never);
      betaEl.listeners["pointerup"]?.[0]?.({ pointerId: 9 } as never);

      const a2 = parsePos(alphaPaint);
      const b2 = parsePos(betaPaint);
      assert.ok(Math.abs(b2.x - a1.x) <= 0.2, `beta must hold dropped X (${b2.x} vs ${a1.x})`);
      assert.ok(Math.abs(b2.y - a1.y) <= 0.2, `beta must hold dropped Y (${b2.y} vs ${a1.y})`);
      assert.ok(Math.hypot(a2.x - b2.x, a2.y - b2.y) > 40, "alpha must make way for newer beta");

      // 4. Resource card drag also ignores spurious lostpointercapture while primary button is held.
      const savesBeforeRes = savedLog.length;
      resEl.listeners["pointerdown"]?.[0]?.({
        button: 0,
        pointerId: 10,
        clientX: 600,
        clientY: 500,
        preventDefault: () => {},
        stopPropagation: () => {},
      } as never);
      resEl.listeners["lostpointercapture"]?.[0]?.({
        pointerId: 10,
        pointerType: "mouse",
        buttons: 1,
      } as never);
      resEl.listeners["pointermove"]?.[0]?.({
        pointerId: 10,
        pointerType: "mouse",
        buttons: 1,
        clientX: 660,
        clientY: 480,
      } as never);
      resEl.listeners["pointerup"]?.[0]?.({ pointerId: 10 } as never);
      assert.ok(
        savedLog.length > savesBeforeRes,
        "resource card drag must survive spurious lostpointercapture with buttons===1",
      );
    } finally {
      win["matchMedia"] = prevMatchMedia;
      dom.restore();
    }
  });

  it("keeps skydive-pill centered on active press, skips canvas capture on empty-line CTAs, avoids claude icon fallback for unknown hosts, and tracks spine labels on resource drags", () => {
    // 1. Centered skydive-pill keeps translateX(-50%) on active press and exposes a focus-visible ring.
    const appCss = readFileSync(new URL("../src/ui/page/app.css", import.meta.url), "utf8");
    assert.equal(
      /button:not\(:disabled\):active\s*\{\s*transform:/.test(appCss),
      false,
      "global button:active must not overwrite transform: translateX(-50%) on centered pills",
    );
    assert.match(appCss, /:where\(button:not\(:disabled\)\):active\s*\{\s*scale:\s*0\.965;/);
    assert.match(
      appCss,
      /button\.skydive-pill:not\(:disabled\):active\s*\{[^}]*translateX\(-50%\)\s*scale\(0\.965\)[^}]*scale:\s*1;/,
    );
    assert.match(appCss, /\.skydive-pill:focus-visible\s*\{/);

    // 2. Empty-line CTA buttons are skipped in all three skipCanvasDragSel branches and stop pointerdown.
    const cameraJs = readFileSync(
      new URL("../src/ui/page/canvas-camera.js", import.meta.url),
      "utf8",
    );
    const skipMatches = cameraJs.match(/\.t-sel-cta,\s*\.t-empty-btn/g) ?? [];
    assert.equal(
      skipMatches.length,
      3,
      "all three skipCanvasDragSel branches in canvas-camera.js must skip .t-empty-btn",
    );
    const overviewJs = readFileSync(new URL("../src/ui/page/overview.js", import.meta.url), "utf8");
    assert.match(
      overviewJs,
      /b2\.addEventListener\("pointerdown",\s*\(ev\)\s*=>\s*ev\.stopPropagation\(\)\)/,
    );

    // 3. Unknown or unreported hosts fall back to neutral "server" rather than "claude".
    assert.equal(hostIconName(null), "server");
    assert.equal(hostIconName(""), "server");
    assert.equal(hostIconName("opencode"), "server");
    assert.equal(hostIconName("custom-host"), "server");
    assert.equal(hostIconName("claude-code"), "claude");
    assert.equal(hostIconName("anthropic"), "claude");
    assert.equal(hostIconName("codex"), "codex");
    assert.equal(hostIconName("antigravity"), "antigravity");
    assert.equal(hostIconName("dsh"), "dsh");

    // 4. Spine section label follows dragged device cards live.
    const dom = installFakeDom(["cosmos-viewport", "cosmos-stage", "cosmos-tooltip"]);
    try {
      const vp = dom.el("cosmos-viewport") as unknown as Record<string, unknown>;
      const stage = dom.el("cosmos-stage");
      const tip = dom.el("cosmos-tooltip") as unknown as Record<string, unknown>;
      vp["clientWidth"] = 1200;
      vp["clientHeight"] = 620;
      vp["getBoundingClientRect"] = () => ({ left: 0, top: 0, width: 1200, height: 620 });
      tip["style"] = {};
      tip["offsetWidth"] = 200;
      tip["offsetHeight"] = 48;

      renderConstellationCosmos({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: vp as never,
        stageEl: stage as never,
        tooltipEl: tip as never,
        currentLine: "alpha",
        islands: [
          {
            line: "alpha",
            mode: "star",
            team: false,
            hubName: "hub",
            seats: [{ seat: "hub", state: "idle" }],
            blockedCount: 0,
            workingCount: 0,
            waitCount: 0,
            doneTasks: 0,
            totalTasks: 0,
          },
        ],
        resources: {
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
        },
        offsets: new Map(),
        focusKey: null,
        onFocusChange: () => {},
        onSelectLine: () => {},
        onQuickDispatchLine: () => {},
      });

      const svg = stage.children[0];
      assert.ok(svg !== undefined && svg.tag === "svg");
      (svg as unknown as Record<string, unknown>)["getBoundingClientRect"] = () => ({
        left: 0,
        top: 0,
        width: 1200,
        height: 620,
      });
      const resEl = dom.findAll(svg, (n) => n.attrs["data-cosmos-res"] === "dev:mac")[0];
      const lblEl = dom.findAll(svg, (n) => n.attrs["class"] === "c-spine-lbl")[0];
      assert.ok(resEl && lblEl);
      const startLblX = Number(lblEl.attrs["x"]);
      const startLblY = Number(lblEl.attrs["y"]);

      resEl.listeners["pointerdown"]?.[0]?.({
        button: 0,
        pointerId: 1,
        clientX: 600,
        clientY: 500,
        preventDefault: () => {},
        stopPropagation: () => {},
      } as never);
      resEl.listeners["pointermove"]?.[0]?.({
        pointerId: 1,
        pointerType: "mouse",
        buttons: 1,
        clientX: 720,
        clientY: 460,
      } as never);
      resEl.listeners["pointerup"]?.[0]?.({ pointerId: 1 } as never);

      assert.ok(
        Number(lblEl.attrs["x"]) > startLblX + 100,
        `spine label X must follow dragged device card (${startLblX} -> ${lblEl.attrs["x"]})`,
      );
      assert.ok(
        Number(lblEl.attrs["y"]) < startLblY - 20,
        `spine label Y must follow dragged device card (${startLblY} -> ${lblEl.attrs["y"]})`,
      );
    } finally {
      dom.restore();
    }
  });

  describe("board marquee full-containment selection and tool mode sync", () => {
    it("selects only board cards whose inner box is contained in the marquee rect", () => {
      type FakeItem = {
        attrs: Record<string, string>;
        boxRect: {
          left: number;
          top: number;
          right: number;
          bottom: number;
          width: number;
          height: number;
        };
        outerRect: {
          left: number;
          top: number;
          right: number;
          bottom: number;
          width: number;
          height: number;
        };
      };
      const makeNode = (item: FakeItem) => ({
        getAttribute: (k: string) => item.attrs[k] ?? null,
        getBoundingClientRect: () => item.outerRect,
        querySelector: () => ({
          getBoundingClientRect: () => item.boxRect,
        }),
      });
      const host = {
        querySelectorAll: () => [
          makeNode({
            attrs: { "data-drag-key": "architect", "data-seat": "architect" },
            boxRect: { left: 100, top: 100, right: 260, bottom: 180, width: 160, height: 80 },
            outerRect: { left: 88, top: 88, right: 272, bottom: 192, width: 184, height: 104 },
          }),
          makeNode({
            attrs: { "data-drag-key": "neighbor", "data-seat": "neighbor" },
            boxRect: { left: 290, top: 100, right: 450, bottom: 180, width: 160, height: 80 },
            outerRect: { left: 250, top: 88, right: 462, bottom: 192, width: 212, height: 104 },
          }),
          makeNode({
            attrs: { "data-drag-key": "pool:mac:worker-" },
            boxRect: { left: 100, top: 200, right: 260, bottom: 260, width: 160, height: 60 },
            outerRect: { left: 100, top: 200, right: 260, bottom: 260, width: 160, height: 60 },
          }),
          makeNode({
            attrs: { "data-drag-key": "src:github" },
            boxRect: { left: 96, top: 280, right: 240, bottom: 320, width: 144, height: 40 },
            outerRect: { left: 96, top: 280, right: 240, bottom: 320, width: 144, height: 40 },
          }),
        ],
      };

      // Marquee encloses architect + pool:mac:worker- + src:github (within 6px tolerance), while grazing neighbor's outer halo & left edge.
      const selected = collectMarqueeContainedKeys(
        host as unknown as Parameters<typeof collectMarqueeContainedKeys>[0],
        {
          left: 98,
          top: 96,
          right: 305,
          bottom: 322,
        },
      );
      assert.deepEqual(selected, ["architect", "pool:mac:worker-", "src:github"]);
    });

    it("syncToolMode toggles .is-select-mode on the board viewport when switching pan/select tools", () => {
      const dom = installFakeDom([
        "territory-viewport",
        "territory-world",
        "constellation-view",
        "marquee-box",
      ]);
      try {
        const win = (globalThis as Record<string, unknown>)["window"] as Record<string, unknown>;
        win["addEventListener"] = () => {};
        let toolMode: "pan" | "select" = "pan";
        const vp = dom.el("territory-viewport");
        type CamEl = Parameters<typeof initCanvasPanZoom>[0];
        const ctrl = initCanvasPanZoom(
          vp as unknown as CamEl,
          dom.el("territory-world") as unknown as CamEl,
          dom.el("constellation-view") as unknown as CamEl,
          dom.el("marquee-box") as unknown as CamEl,
          {
            isConstellation: () => false,
            getToolMode: () => toolMode,
            onEnterConstellation: () => {},
            onExitConstellation: () => {},
            onCameraChange: () => {},
            onMarqueeSelect: () => {},
            onClearSelection: () => {},
          },
        );
        assert.equal(vp.classList.contains("is-select-mode"), false);
        toolMode = "select";
        ctrl.syncToolMode();
        assert.equal(vp.classList.contains("is-select-mode"), true);
        toolMode = "pan";
        ctrl.syncToolMode();
        assert.equal(vp.classList.contains("is-select-mode"), false);

        // User-adjusted camera tracking for automatic timeline height re-fitting (#739)
        assert.equal(ctrl.hasUserAdjusted(), false);
        ctrl.zoomBy(1.18, false);
        assert.equal(ctrl.hasUserAdjusted(), true);
        ctrl.fitToView({}, false);
        assert.equal(ctrl.hasUserAdjusted(), false, "fitToView restores auto-fitted camera state");
        ctrl.resetView(false);
        assert.equal(ctrl.hasUserAdjusted(), true);
        ctrl.fitToView({}, false);
        assert.equal(ctrl.hasUserAdjusted(), false);
        ctrl.panToSvgPoint(120, 80, 800, 400, false);
        assert.equal(ctrl.hasUserAdjusted(), true);
      } finally {
        dom.restore();
      }
    });

    it("prunes gone seats, sources, and dissolved pools from selectedNodes so selection count drops", () => {
      const objects = new Map<string, Record<string, unknown>>([
        ["architect", { seat: "architect", instance: "i-a", state: "idle" }],
        ["gone-seat", { seat: "gone-seat", instance: "i-g", state: "idle" }],
        ["feishu", { seat: "feishu", state: "connected" }],
      ]);
      const selectedNodes = new Set(["architect", "gone-seat", "src:feishu", "pool:mac|worker-"]);

      // Seat goes away via status/board gone event and pool dissolves
      objects.delete("gone-seat");
      const changed = pruneStaleSelectedNodes(selectedNodes, objects, []);
      assert.equal(changed, true);
      assert.deepEqual([...selectedNodes], ["architect", "src:feishu"]);

      // Seat removed via evictRemovedSeat (stays === false) also drops it from page.selectedNodes
      const pageState = {
        line: "my-fleet",
        status: { objects },
        allLines: new Map([["my-fleet", { objects: new Map(objects) }]]),
        selectedNodes,
      };
      assert.equal(evictRemovedSeat(pageState, "my-fleet", "architect", false), true);
      assert.deepEqual([...selectedNodes], ["src:feishu"]);

      // Source removed
      objects.delete("feishu");
      assert.equal(pruneStaleSelectedNodes(selectedNodes, objects, null), true);
      assert.equal(selectedNodes.size, 0);
    });
  });

  it("renders recognizable grey Needs-you placeholders with bidirectional hover/click jump and Sources heading/explanation (#732)", () => {
    const dom = installFakeDom([
      "territory-viewport",
      "territory-graph",
      "canvas-minimap",
      "canvas-tooltip",
      "canvas-meta",
      "account-rail",
      "line-badges",
      "canvas-stage",
      "ctrl-clear-focus",
      "ctrl-reset-pos",
    ]);
    try {
      const tvp = dom.el("territory-viewport") as unknown as Record<string, unknown>;
      tvp["clientWidth"] = 1280;
      tvp["clientHeight"] = 720;
      const tip = dom.el("canvas-tooltip");

      const objs = new Map<string, Record<string, unknown>>([
        ["hub", { seat: "hub", user: "alice", host: "claude-code", state: "idle", instance: "i0" }],
        [
          "api",
          {
            seat: "api",
            user: "alice",
            host: "codex",
            state: "blocked",
            instance: "i1",
            signals: { question: { kind: "question", text: "Choose rate-limit cache fallback?" } },
          },
        ],
        ["w1", { seat: "w1", user: "alice", host: "claude-code", state: "idle", instance: "i2" }],
        ["w2", { seat: "w2", user: "alice", host: "claude-code", state: "idle", instance: "i3" }],
        ["w3", { seat: "w3", user: "alice", host: "claude-code", state: "idle", instance: "i4" }],
        ["w4", { seat: "w4", user: "alice", host: "claude-code", state: "idle", instance: "i5" }],
        ["feishu", { seat: "feishu", state: "connected" }],
        ["cron", { seat: "cron", state: "disconnected" }],
      ]);

      const openedSeats: string[] = [];
      const drawOnce = (rev: string) =>
        renderTerritoryCanvas({
          doc: (globalThis as Record<string, unknown>)["document"] as never,
          viewportEl: tvp as never,
          graphHost: dom.el("territory-graph") as never,
          minimapEl: dom.el("canvas-minimap") as never,
          tooltipEl: tip as never,
          metaEl: dom.el("canvas-meta") as never,
          accountRailEl: dom.el("account-rail") as never,
          lineBadgesEl: dom.el("line-badges") as never,
          clearFocusBtn: dom.el("ctrl-clear-focus") as never,
          resetPosBtn: dom.el("ctrl-reset-pos") as never,
          objects: objs,
          line: "my-fleet",
          rules: { version: 2, star: { hub: "hub" } },
          messages: new Map(),
          threads: new Map(),
          seenPairs: new Set(),
          localDevice: "desktop",
          me: "alice",
          lens: "flow",
          permActor: "__person__",
          permDryVerdict: null,
          showRules: true,
          activeOnly: false,
          selectedSeat: null,
          selectedNodes: new Set(),
          highlightedThread: null,
          highlightAccount: null,
          expandedPools: new Set(),
          collabVisibility: new Map(),
          nodeOffsets: new Map(),
          renderRev: rev,
          getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
          onPanToSvg: () => {},
          onInteractionChange: () => {},
          onOffsetsChanged: () => {},
          onSelectSeat: (s) => openedSeats.push(s),
          onClickOperator: () => {},
          onSelectPermActor: () => {},
          onInspectAirlock: () => {},
          onToggleNodeSelect: () => {},
          onPortConnect: () => {},
          onTogglePool: () => {},
          onToggleCollabVis: () => {},
          onHoverAccount: () => {},
          onClickAccount: () => {},
        });

      drawOnce("r1");
      // Second draw with identical renderRev hits TERRITORY_RENDER_CACHE; seats stay in place
      drawOnce("r1");

      const graph = dom.el("territory-graph");
      const apiNode = dom.findAll(graph, (n) => n.attrs["data-seat"] === "api")[0];
      assert.ok(apiNode !== undefined, "@api must render in place on the board");
      assert.ok(
        dom.findAll(apiNode, (n) => (n.attrs["class"] ?? "").includes("t-alert-pill")).length === 1,
        "@api board card renders alert pill in place",
      );
      assert.ok(
        typeof apiNode.listeners["pointerdown"]?.[0] === "function",
        "@api board card binds direct click/drag interaction in place",
      );
      void openedSeats;

      // 4. "Sources" heading and exact hover explanation + connected status
      const srcHeading = dom.findAll(graph, (n) => n.attrs["data-sources-heading"] === "1")[0];
      assert.ok(srcHeading, "Sources heading must be rendered");
      assert.equal(srcHeading.textContent, "Sources");

      const feishuEl = dom.findAll(graph, (n) => n.attrs["data-source"] === "feishu")[0];
      const cronEl = dom.findAll(graph, (n) => n.attrs["data-source"] === "cron")[0];
      assert.ok(feishuEl && cronEl);

      feishuEl.listeners["mousemove"]?.[0]?.({ clientX: 40, clientY: 40 } as never);
      const feishuTip = dom
        .findAll(tip, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(feishuTip.includes("feishu · connected"), `expected heading in: ${feishuTip}`);
      assert.ok(
        feishuTip.includes(
          "A source: a script, a timer or a connector that sends messages here. Nothing can be sent to it.",
        ),
      );
      assert.equal(feishuTip.includes("Connected."), false);

      cronEl.listeners["mousemove"]?.[0]?.({ clientX: 40, clientY: 80 } as never);
      const cronTip = dom
        .findAll(tip, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(cronTip.includes("cron · not connected"), `expected heading in: ${cronTip}`);
      assert.ok(
        cronTip.includes(
          "A source: a script, a timer or a connector that sends messages here. Nothing can be sent to it.",
        ),
      );
      assert.equal(cronTip.includes("Not connected."), false);
    } finally {
      dom.restore();
    }
  });

  it("caches SVG DOM without renderRev, refreshes live callbacks, avoids mousemove reflows, and drags in place", () => {
    const dom = installFakeDom([
      "territory-viewport",
      "territory-graph",
      "canvas-minimap",
      "canvas-tooltip",
      "canvas-meta",
      "account-rail",
      "line-badges",
      "attention-swimlane",
      "canvas-stage",
      "ctrl-clear-focus",
      "ctrl-reset-pos",
    ]);
    const prevRaf = (globalThis as Record<string, unknown>)["requestAnimationFrame"];
    delete (globalThis as Record<string, unknown>)["requestAnimationFrame"];
    try {
      const winListeners: Record<string, ((ev: unknown) => void)[]> = {};
      const win = (globalThis as Record<string, unknown>)["window"] as Record<string, unknown>;
      win["addEventListener"] = (ev: string, fn: (e: unknown) => void) => {
        winListeners[ev] ??= [];
        winListeners[ev].push(fn);
      };
      win["removeEventListener"] = (ev: string, fn: (e: unknown) => void) => {
        winListeners[ev] = (winListeners[ev] ?? []).filter((f) => f !== fn);
      };
      const tvp = dom.el("territory-viewport") as unknown as Record<string, unknown>;
      tvp["clientWidth"] = 1280;
      tvp["clientHeight"] = 720;
      let vpRectReads = 0;
      tvp["getBoundingClientRect"] = () => {
        vpRectReads += 1;
        return { left: 0, top: 0, width: 1280, height: 720 };
      };

      const graph = dom.el("territory-graph");
      let graphReplaces = 0;
      const origGraphReplace = graph.replaceChildren.bind(graph);
      graph.replaceChildren = (...ns) => {
        graphReplaces += 1;
        origGraphReplace(...ns);
      };

      const tip = dom.el("canvas-tooltip");
      let tipReplaces = 0;
      const origTipReplace = tip.replaceChildren.bind(tip);
      tip.replaceChildren = (...ns) => {
        tipReplaces += 1;
        origTipReplace(...ns);
      };

      const objs = new Map<string, Record<string, unknown>>([
        ["hub", { seat: "hub", user: "alice", host: "claude-code", state: "idle", instance: "i0" }],
        ["api", { seat: "api", user: "alice", host: "codex", state: "working", instance: "i1" }],
        ["ui", { seat: "ui", user: "alice", host: "claude-code", state: "idle", instance: "i2" }],
      ]);
      const nodeOffsets = new Map<string, { dx: number; dy: number }>();
      const clickedByFirst: string[] = [];
      const clickedBySecond: string[] = [];
      let offsetsCommitted = 0;

      const renderWith = (
        onSelect: (seat: string) => void,
        localAccounts: readonly Record<string, unknown>[] = [],
        extra: {
          messages?: Map<string, Record<string, unknown>>;
          threads?: Map<string, unknown>;
          highlightedThread?: string | null;
        } = {},
      ) =>
        renderTerritoryCanvas({
          doc: dom.doc as never,
          viewportEl: tvp as never,
          graphHost: graph as never,
          minimapEl: dom.el("canvas-minimap") as never,
          tooltipEl: tip as never,
          metaEl: dom.el("canvas-meta") as never,
          accountRailEl: dom.el("account-rail") as never,
          lineBadgesEl: dom.el("line-badges") as never,
          clearFocusBtn: dom.el("ctrl-clear-focus") as never,
          resetPosBtn: dom.el("ctrl-reset-pos") as never,
          objects: objs,
          line: "my-fleet",
          rules: { version: 2, star: { hub: "hub" } },
          messages: (extra.messages ?? new Map()) as never,
          threads: (extra.threads ?? new Map()) as never,
          seenPairs: new Set(),
          localDevice: "desktop",
          me: "alice",
          localAccounts,
          lens: "flow",
          permActor: "__person__",
          permDryVerdict: null,
          showRules: true,
          activeOnly: false,
          selectedSeat: null,
          selectedNodes: new Set(),
          highlightedThread: extra.highlightedThread ?? null,
          highlightAccount: null,
          expandedPools: new Set(),
          collabVisibility: new Map(),
          nodeOffsets,
          getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
          onPanToSvg: () => {},
          onInteractionChange: () => {},
          onOffsetsChanged: () => {
            offsetsCommitted += 1;
          },
          onSelectSeat: onSelect,
          onClickOperator: () => {},
          onSelectPermActor: () => {},
          onInspectAirlock: () => {},
          onToggleNodeSelect: () => {},
          onPortConnect: () => {},
          onTogglePool: () => {},
          onToggleCollabVis: () => {},
          onHoverAccount: () => {},
          onClickAccount: () => {},
        });

      // 1. Intrinsic render cache hits WITHOUT renderRev and delegates to latest callback closures
      renderWith((s) => clickedByFirst.push(s));
      assert.equal(graphReplaces, 1);
      const svg1 = graph.children[0];
      assert.ok(svg1 !== undefined);

      dom.el("line-badges").replaceChildren();
      renderWith(
        (s) => clickedBySecond.push(s),
        [
          {
            host: "claude-code",
            config_dir: "/Users/alice/.claude-work",
            account_label: "claude-work",
            quota: {
              state: "known",
              level: "ok",
              observed_at: "2026-12-27T10:00:00Z",
              windows: [{ name: "5h", used_percent: 42, resets_at: "2026-12-27T12:00:00Z" }],
            },
          },
        ],
      );
      assert.equal(
        graphReplaces,
        1,
        "identical board inputs and async account-rail refreshes must hit TERRITORY_RENDER_CACHE without renderRev",
      );
      assert.equal(graph.children[0], svg1);
      assert.ok(
        dom.el("line-badges").children.length >= 1,
        "cache hit must restore topology line badges after app.js resets #line-badges",
      );

      const apiNode = dom.findAll(graph, (n) => n.attrs["data-seat"] === "api")[0];
      assert.ok(apiNode !== undefined);
      apiNode.listeners["pointerdown"]?.[0]?.({
        button: 0,
        clientX: 200,
        clientY: 200,
        target: null,
        stopPropagation: () => {},
        preventDefault: () => {},
      } as never);
      for (const fn of [...(winListeners["pointerup"] ?? [])]) {
        fn({ button: 0, clientX: 200, clientY: 200, shiftKey: false });
      }
      assert.deepEqual(clickedByFirst, []);
      assert.deepEqual(
        clickedBySecond,
        ["api"],
        "cached SVG must invoke the latest onSelectSeat closure",
      );

      // 2. 60 consecutive mousemove events measure viewport rect at most once and position via translate3d
      vpRectReads = 0;
      tipReplaces = 0;
      for (let step = 0; step < 60; step++) {
        apiNode.listeners["mousemove"]?.[0]?.({
          clientX: 120 + step,
          clientY: 160,
        } as never);
      }
      assert.equal(tip.hidden, false);
      assert.ok(
        vpRectReads <= 1,
        `expected <= 1 getBoundingClientRect read across 60 mousemoves, got ${vpRectReads}`,
      );
      assert.ok(
        tipReplaces <= 1,
        `expected <= 1 tooltip replaceChildren across 60 mousemoves, got ${tipReplaces}`,
      );
      assert.ok(
        String(tip.style["transform"] ?? "").startsWith("translate3d("),
        `expected translate3d tooltip transform, got ${String(tip.style["transform"])}`,
      );

      // 3. Dragging across 12 pointermove frames translates <g> in place with 0 SVG replacements until drop
      (svg1 as unknown as Record<string, unknown>)["getBoundingClientRect"] = () => ({
        left: 0,
        top: 0,
        width: Number(svg1.attrs["width"]),
        height: Number(svg1.attrs["height"]),
      });
      const replacesBeforeDrag = graphReplaces;
      apiNode.listeners["pointerdown"]?.[0]?.({
        button: 0,
        clientX: 200,
        clientY: 200,
        target: null,
        stopPropagation: () => {},
        preventDefault: () => {},
      } as never);
      for (let step = 1; step <= 12; step++) {
        for (const fn of [...(winListeners["pointermove"] ?? [])]) {
          fn({ clientX: 200 + step * 5, clientY: 200 + step * 3, altKey: true });
        }
      }
      assert.equal(
        graphReplaces,
        replacesBeforeDrag,
        "active pointermove frames must update transforms in place with zero SVG replacements",
      );
      assert.equal(apiNode.attrs["transform"], "translate(60 36)");

      for (const fn of [...(winListeners["pointerup"] ?? [])]) {
        fn({ button: 0, clientX: 260, clientY: 236, shiftKey: false });
      }
      assert.equal(offsetsCommitted, 1);
      assert.deepEqual(nodeOffsets.get("api"), { dx: 60, dy: 36 });

      // Follow-up draw after onOffsetsChanged hits the updated cache with zero extra SVG replacement
      const replacesAfterDrop = graphReplaces;
      renderWith((s) => clickedBySecond.push(s));
      assert.equal(
        graphReplaces,
        replacesAfterDrop,
        "post-drop draw() must hit updated render cache",
      );

      // 4. Real state mutation invalidates cache immediately even without renderRev
      objs.set("ui", {
        seat: "ui",
        user: "alice",
        host: "claude-code",
        state: "blocked",
        instance: "i2",
      });
      renderWith((s) => clickedBySecond.push(s));
      assert.equal(
        graphReplaces,
        replacesAfterDrop + 1,
        "state change must invalidate render cache",
      );
      const uiNode = dom.findAll(graph, (n) => n.attrs["data-seat"] === "ui")[0];
      assert.ok((uiNode?.attrs["class"] ?? "").includes("st-blocked"));

      // 5. Highlighted thread: a new participant joining via a non-seat topic subject (0 new flow edges)
      //    invalidates the render cache and undims that seat immediately.
      const topicMsgs = new Map<string, Record<string, unknown>>([
        [
          "m-topic-1",
          {
            id: "m-topic-1",
            subject: "t.notes",
            from: { kind: "seat", name: "hub" },
            reply_to: null,
            refs: [],
            ts: "2026-12-28T01:00:00Z",
            body: "Start topic discussion",
          },
        ],
      ]);
      renderWith((s) => clickedBySecond.push(s), [], {
        messages: topicMsgs,
        threads: buildThreads(topicMsgs.values() as never, objs),
        highlightedThread: "m-topic-1",
      });
      const replacesWithHighlightedRoot = graphReplaces;
      const apiBeforeJoin = dom.findAll(graph, (n) => n.attrs["data-seat"] === "api")[0];
      assert.ok(
        (apiBeforeJoin?.attrs["class"] ?? "").includes("is-dim"),
        "non-participant @api starts dimmed when thread m-topic-1 is highlighted",
      );

      topicMsgs.set("m-topic-2", {
        id: "m-topic-2",
        subject: "t.notes",
        from: { kind: "seat", name: "api" },
        reply_to: "m-topic-1",
        refs: [],
        ts: "2026-12-28T01:00:05Z",
        body: "Joining topic without adding a seat-to-seat flow edge",
      });
      const updatedThreads = buildThreads(topicMsgs.values() as never, objs);
      assert.deepEqual(updatedThreads.get("m-topic-1")?.participants, ["hub", "api"]);

      renderWith((s) => clickedBySecond.push(s), [], {
        messages: topicMsgs,
        threads: updatedThreads,
        highlightedThread: "m-topic-1",
      });
      assert.equal(
        graphReplaces,
        replacesWithHighlightedRoot + 1,
        "new participant in highlighted thread must invalidate cache even without a new flow edge",
      );
      const apiAfterJoin = dom.findAll(graph, (n) => n.attrs["data-seat"] === "api")[0];
      const uiStillOut = dom.findAll(graph, (n) => n.attrs["data-seat"] === "ui")[0];
      assert.equal(
        (apiAfterJoin?.attrs["class"] ?? "").includes("is-dim"),
        false,
        "new participant @api must no longer be dimmed",
      );
      assert.ok(
        (apiAfterJoin?.attrs["class"] ?? "").includes("is-hi"),
        "new participant @api must be highlighted",
      );
      assert.ok(
        (uiStillOut?.attrs["class"] ?? "").includes("is-dim"),
        "non-participant @ui stays dimmed",
      );
    } finally {
      if (prevRaf !== undefined) {
        (globalThis as Record<string, unknown>)["requestAnimationFrame"] = prevRaf;
      }
      dom.restore();
    }
  });

  it("highlights root and descendant thread participants on the Board canvas when highlightedThread is set", () => {
    const dom = installFakeDom([
      "territory-viewport",
      "territory-graph",
      "canvas-minimap",
      "canvas-tooltip",
      "canvas-meta",
      "account-rail",
      "line-badges",
      "canvas-stage",
      "ctrl-clear-focus",
      "ctrl-reset-pos",
    ]);
    try {
      const objs = new Map<string, Record<string, unknown>>([
        [
          "hub",
          { seat: "hub", user: "alice", device_name: "desktop", state: "idle", instance: "i0" },
        ],
        [
          "api",
          { seat: "api", user: "alice", device_name: "desktop", state: "working", instance: "i1" },
        ],
        [
          "ui",
          { seat: "ui", user: "alice", device_name: "desktop", state: "idle", instance: "i2" },
        ],
        [
          "docs",
          { seat: "docs", user: "alice", device_name: "desktop", state: "idle", instance: "i3" },
        ],
      ]);
      const msgs = new Map<string, Record<string, unknown>>([
        [
          "t-root",
          {
            id: "t-root",
            ts: "2026-12-25T10:00:00Z",
            subject: "seat.api",
            from: { kind: "seat", name: "hub" },
            origin: "session",
            reply_to: null,
            refs: [],
            body: "Ship v0.4.0 endpoint",
          },
        ],
        [
          "t-child",
          {
            id: "t-child",
            ts: "2026-12-25T10:02:00Z",
            subject: "seat.ui",
            from: { kind: "seat", name: "api" },
            origin: "session",
            reply_to: null,
            refs: ["t-root"],
            body: "Wire UI client to new endpoint",
          },
        ],
      ]);
      const threads = buildThreads(msgs.values() as never, objs);

      renderTerritoryCanvas({
        doc: dom.doc as never,
        viewportEl: dom.el("territory-viewport") as never,
        graphHost: dom.el("territory-graph") as never,
        minimapEl: dom.el("canvas-minimap") as never,
        tooltipEl: dom.el("canvas-tooltip") as never,
        metaEl: dom.el("canvas-meta") as never,
        accountRailEl: dom.el("account-rail") as never,
        lineBadgesEl: dom.el("line-badges") as never,
        clearFocusBtn: dom.el("ctrl-clear-focus") as never,
        resetPosBtn: dom.el("ctrl-reset-pos") as never,
        objects: objs,
        line: "my-fleet",
        rules: { version: 2, star: { hub: "hub" } },
        messages: msgs as never,
        threads,
        seenPairs: new Set(),
        localDevice: "desktop",
        me: "alice",
        lens: "flow",
        permActor: "__person__",
        permDryVerdict: null,
        showRules: true,
        activeOnly: false,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: "t-child",
        highlightAccount: null,
        expandedPools: new Set(),
        ephemeralSeats: new Map([["docs", { taskTitle: "Quick doc review" }]]) as never,
        collabVisibility: new Map(),
        nodeOffsets: new Map(),
        renderRev: "r-hi-1",
        getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
        onPanToSvg: () => {},
        onInteractionChange: () => {},
        onOffsetsChanged: () => {},
        onSelectSeat: () => {},
        onClickOperator: () => {},
        onSelectPermActor: () => {},
        onInspectAirlock: () => {},
        onToggleNodeSelect: () => {},
        onPortConnect: () => {},
        onTogglePool: () => {},
        onToggleCollabVis: () => {},
        onHoverAccount: () => {},
        onClickAccount: () => {},
      });

      assert.equal(dom.el("ctrl-clear-focus").hidden, false);
      const graph = dom.el("territory-graph");
      const nodeOf = (seat: string) => dom.findAll(graph, (n) => n.attrs["data-seat"] === seat)[0];
      const hasSvgClass = (seat: string, cls: string) =>
        (nodeOf(seat)?.attrs["class"] ?? "").split(/\s+/).includes(cls);
      assert.equal(hasSvgClass("hub", "is-hi"), true);
      assert.equal(hasSvgClass("api", "is-hi"), true);
      assert.equal(hasSvgClass("ui", "is-hi"), true);
      assert.equal(hasSvgClass("docs", "is-dim"), true);

      // Hovering ephemeral badge uses ephMeta cleanly without ReferenceError
      const flame = dom.findAll(graph, (n) => n.attrs["data-ephemeral-seat"] === "docs")[0];
      assert.ok(flame !== undefined);
      flame.listeners["mousemove"]?.[0]?.({
        clientX: 100,
        clientY: 80,
        stopPropagation: () => {},
      } as never);
      const tipText = dom
        .findAll(dom.el("canvas-tooltip"), () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(tipText.includes("Quick doc review"));
    } finally {
      dom.restore();
    }
  });

  it("shows reply_blocked on board cards, drawer composer, For you, and Threads, and skips transcript follow when transcript=false", async () => {
    const dom = installFakeDom([
      "territory-viewport",
      "territory-graph",
      "canvas-minimap",
      "canvas-tooltip",
      "canvas-meta",
      "account-rail",
      "line-badges",
      "canvas-stage",
      "ctrl-clear-focus",
      "ctrl-reset-pos",
      "seat-drawer",
      "drawer-backdrop",
      "drawer-host-ic",
      "drawer-seat-name",
      "drawer-seat-state",
      "drawer-seat-sub",
      "drawer-actions",
      "drawer-tabs",
      "drawer-tab-slider",
      "drawer-tab-overview",
      "drawer-tab-transcript",
      "drawer-tx-badge",
      "drawer-overview-pane",
      "drawer-transcript-pane",
      "drawer-ephemeral-sec",
      "drawer-question-sec",
      "drawer-health-sec",
      "drawer-bg-sec",
      "drawer-steps-sec",
      "drawer-steps",
      "drawer-queue-cnt",
      "drawer-queue",
      "drawer-lost",
      "drawer-detail",
      "drawer-result-sec",
      "drawer-tx-filters",
      "drawer-tx-scope",
      "drawer-tx-broken",
      "drawer-tx-notice",
      "drawer-tx-list",
      "drawer-composer",
      "drawer-compose-warn",
      "drawer-compose-perm-note",
      "drawer-sent-list",
      "drawer-compose-input",
      "drawer-compose-now-note",
      "drawer-compose-attach",
      "drawer-compose-delivery",
      "drawer-compose-turn",
      "drawer-compose-now",
      "drawer-compose-hint",
      "drawer-compose-send",
      "tasks-coverage",
      "tasks",
      "thread-head",
      "thread-body",
      "thread-jump-rail",
      "rel-map",
      "rel-list",
      "participants",
      "composer-to",
      "composer-to-btn",
      "composer-to-label",
      "composer-cc-wrap",
      "composer-now-mode",
      "composer-text",
      "composer-send",
      "composer-note",
      "composer-guard",
      "composer-risks",
      "log",
      "message",
    ]);
    try {
      const adapters = [
        {
          host: "codex",
          accounts: "config_dir",
          account_env: ["CODEX_HOME"],
          default_capabilities: { push: ["turn", "passive"], take: [], confirms: false },
          permission_modes: ["read-only", "workspace-write", "danger-full-access"],
          sandbox_write_modes: ["workspace-write"],
          seat_socket_modes: ["read-only", "workspace-write"],
          default_permission_mode: "read-only",
          open_command: null,
          attach_command: null,
          transcript: true,
        },
        {
          host: "acp-notx",
          accounts: "single",
          account_env: [],
          default_capabilities: { push: ["turn"], take: [], confirms: false },
          permission_modes: ["read-only"],
          open_command: null,
          attach_command: null,
          transcript: false,
        },
      ];
      const objects = new Map<string, Record<string, unknown>>([
        [
          "cx",
          {
            seat: "cx",
            host: "codex",
            state: "idle",
            instance: "1.1",
            session_id: "s_cx",
            permission_mode: "read-only",
            reply_blocked: "socket_failed",
          },
        ],
        [
          "acp",
          {
            seat: "acp",
            host: "acp-notx",
            state: "working",
            instance: "1.2",
            session_id: "s_acp",
          },
        ],
        [
          "mystery",
          {
            seat: "mystery",
            host: "mystery-host",
            state: "idle",
            instance: "1.3",
            reply_blocked: "line_pending",
          },
        ],
      ]);
      const replyBlockedCauses = new Map<string, string>();
      applyLogRecord(
        {
          type: "degraded",
          reason: "reply_blocked",
          seat: "cx",
          message: "EACCES: bind /tmp/cx.sock",
        },
        "team",
        true,
        {
          currentLine: "team",
          queueSeat: null,
          addLogRow: () => {},
          queueMsgFetch: () => {},
          onReplyBlockedCause: ({ line, seat, cause }) =>
            replyBlockedCauses.set(`${line}\0${seat}`, cause),
          onLineChange: () => {},
          refreshQueue: () => {},
        },
      );
      assert.equal(replyBlockedCauses.get("team\0cx"), "EACCES: bind /tmp/cx.sock");

      // 1. Board canvas renders reply_blocked pill/subtitle and unknown host without crashing
      renderTerritoryCanvas({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: dom.el("territory-viewport") as never,
        graphHost: dom.el("territory-graph") as never,
        minimapEl: dom.el("canvas-minimap") as never,
        tooltipEl: dom.el("canvas-tooltip") as never,
        metaEl: dom.el("canvas-meta") as never,
        accountRailEl: dom.el("account-rail") as never,
        lineBadgesEl: dom.el("line-badges") as never,
        clearFocusBtn: dom.el("ctrl-clear-focus") as never,
        resetPosBtn: dom.el("ctrl-reset-pos") as never,
        objects,
        line: "team",
        rules: null,
        messages: new Map(),
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "mac",
        me: "alice",
        localAccounts: [],
        lens: "flow",
        permActor: "__person__",
        permDryTarget: "",
        permDryVerdict: null,
        showRules: true,
        activeOnly: false,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: null,
        highlightAccount: null,
        expandedPools: new Set(),
        collabVisibility: new Map(),
        nodeOffsets: new Map(),
        primarySeats: new Set(),
        wildcardDevices: new Set(),
        replyBlockedCauses,
        getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
        onPanToSvg: () => {},
        onInteractionChange: () => {},
        onOffsetsChanged: () => {},
        onSelectSeat: () => {},
        onCustomizeAvatar: () => {},
        onClickOperator: () => {},
        onSelectPermActor: () => {},
        onInspectAirlock: () => {},
        onToggleNodeSelect: () => {},
        onPortConnect: () => {},
        onTogglePool: () => {},
        onCollapseAllPools: () => {},
        onToggleCollabVis: () => {},
        onHoverAccount: () => {},
        onClickAccount: () => {},
      });
      const graphNodes = dom.findAll(
        dom.el("territory-graph"),
        (n) => n.getAttribute("data-seat") !== null,
      );
      const cxNode = graphNodes.find((n) => n.getAttribute("data-seat") === "cx");
      const mysteryNode = graphNodes.find((n) => n.getAttribute("data-seat") === "mystery");
      const subtreeText = (root: typeof cxNode) =>
        root === undefined
          ? ""
          : dom
              .findAll(root, () => true)
              .map((n) => n.textContent)
              .join(" ");
      assert.equal(cxNode?.getAttribute("data-reply-blocked"), "socket_failed");
      assert.ok(subtreeText(cxNode).includes("No reply"));
      assert.ok(subtreeText(cxNode).includes("EACCES: bind /tmp/cx.sock"));
      assert.equal(mysteryNode?.getAttribute("data-reply-blocked"), "line_pending");
      assert.ok(subtreeText(mysteryNode).includes("Pending"));
      const sheetText = (root: ReturnType<typeof dom.el>) =>
        dom
          .findAll(root, () => true)
          .map((n) => n.textContent)
          .join(" ");
      void sheetText;

      // 2. Seat drawer shows Sandbox: read-only + reply_blocked warning with cause before sending,
      //    and hides Transcript tab + skips seat.transcript.follow when adapter declares transcript=false.
      const wsFrames: Record<string, unknown>[] = [];
      const pageState: Record<string, unknown> = {
        connected: true,
        line: "team",
        me: "alice",
        localDevice: "mac",
        localRawStatus: { adapters, wildcard_seats: [] },
        status: { objects },
        cannotAnswerByLine: new Map(),
        replyBlockedCauses,
        rejectedMessages: new Map(),
        handedMessages: new Map(),
        sendingUnavailableReason: null,
        queueSeat: null,
        queueLine: null,
        drawerTab: "overview",
        transcriptId: null,
        transcriptSeat: null,
        transcriptEntries: [],
        transcriptError: null,
        transcriptFilter: "chat",
        queueTickets: latestOnly(),
        capabilities: { supportsApiV1: true },
        messages: new Map([
          [
            "01JM1",
            {
              id: "01JM1",
              ts: "2026-12-25T10:00:00Z",
              subject: "seat.cx",
              from: { kind: "person", name: "alice" },
              origin: "person",
              reply_to: null,
              refs: [],
              body: "Check code",
            },
          ],
        ]),
        threads: new Map(),
        closedThreads: new Set(),
        knownDeviceNames: new Map(),
        rules: null,
        selectedThread: "01JM1",
        selectedExplicit: true,
        collabSearch: "",
        collabStatus: "all",
        nextId: 1,
      };
      const drawerCtrl = createSeatDrawerController({
        page: pageState,
        el: (id) => dom.el(id) as never,
        ask: async () => ({ ok: true, result: [] }),
        sendWs: (f) => {
          wsFrames.push(f);
          return true;
        },
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        copyText: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        openRemoveSeatSheet: () => {},
        draw: () => {},
      });

      drawerCtrl.openSeatDrawer("cx");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(dom.el("drawer-tab-transcript").hidden, false);
      assert.ok(subtreeText(dom.el("drawer-health-sec")).includes("Sandbox: read-only"));
      assert.ok(subtreeText(dom.el("drawer-health-sec")).includes("EACCES: bind /tmp/cx.sock"));
      assert.equal(dom.el("drawer-compose-warn").hidden, false);
      assert.ok(
        subtreeText(dom.el("drawer-compose-warn")).includes("EACCES: bind /tmp/cx.sock"),
        "drawer composer warns about reply_blocked + cause before typing",
      );
      assert.equal(
        dom
          .findAll(dom.el("drawer-actions"), () => true)
          .some((n) => n.textContent.includes("Enter")),
        false,
        "Codex without attach_command hides Enter button",
      );

      wsFrames.length = 0;
      drawerCtrl.openSeatDrawer("acp", { tab: "transcript" });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(dom.el("drawer-tab-transcript").hidden, true);
      assert.equal(pageState["drawerTab"], "overview");
      assert.equal(
        wsFrames.some((f) => f["follow"] === "seat.transcript.follow"),
        false,
        "adapter with transcript: false must not open seat.transcript.follow",
      );
      drawerCtrl.closeDrawer();

      // 3. "For you" caveats and Threads composer guard surface reply_blocked before sending
      const caveats = describeForYouSeatCaveats({
        line: "team",
        seat: "cx",
        seatObj: objects.get("cx"),
        lineKnown: true,
        cannotAnswer: false,
        replyBlockedCause: "EACCES: bind /tmp/cx.sock",
      });
      assert.ok(caveats.replyBlocked?.includes("EACCES: bind /tmp/cx.sock"));

      const collabCtrl = createCollabViewController({
        page: pageState,
        el: (id) => dom.el(id) as never,
        effectiveHiddenAlertKeys: () => new Set(),
        enterSeatAction: async () => {},
        clearSeat: async () => {},
        openSeatDrawer: () => {},
        closeThreadLocally: () => {},
        draw: () => {},
      });
      pageState["threads"] = buildThreads(
        (pageState["messages"] as Map<string, never>).values(),
        objects,
      );
      collabCtrl.renderCollabView(Date.parse("2026-12-25T10:05:00Z"));
      assert.equal(dom.el("composer-guard").hidden, false);
      assert.ok(subtreeText(dom.el("composer-guard")).includes("EACCES: bind /tmp/cx.sock"));
    } finally {
      dom.restore();
    }
  });

  it("clips wide CJK seat.describe titles before host/primary icons, keeps reply_blocked card rows disjoint, and renders wide exclamation stems across 9-line overview", () => {
    const dom = installFakeDom([
      "territory-viewport",
      "territory-graph",
      "canvas-minimap",
      "canvas-tooltip",
      "canvas-meta",
      "account-rail",
      "line-badges",
      "attention-swimlane",
      "canvas-stage",
      "ctrl-clear-focus",
      "ctrl-reset-pos",
      "cosmos-viewport",
      "cosmos-stage",
      "cosmos-tooltip",
    ]);
    try {
      const objects = new Map<string, Record<string, unknown>>([
        [
          "hub-cjk",
          {
            seat: "hub-cjk",
            state: "working",
            host: "claude-code",
            user: "alice",
            instance: "1.0",
            title:
              "\u753b\u5e03\u7269\u7406\u4e0e\u672c\u673a\u5de5\u4f5c\u53f0\u603b\u63a7\u8c03\u5ea6\u4e2d\u5fc3",
            title_by: "person",
          },
        ],
        [
          "cjk-no-ctx",
          {
            seat: "cjk-no-ctx",
            state: "working",
            host: "codex",
            user: "alice",
            instance: "1.1",
            title: "\u753b\u5e03\u7269\u7406\u4e0e\u672c\u673a\u5de5\u4f5c\u53f0",
            title_by: "person",
            reply_blocked: "collaborators",
          },
        ],
        [
          "cjk-primary",
          {
            seat: "cjk-primary",
            state: "idle",
            host: "codex",
            user: "alice",
            instance: "1.2",
            title: "\u753b\u5e03\u7269\u7406\u4e0e\u672c\u673a\u5de5\u4f5c\u53f0",
            title_by: "person",
            reply_blocked: "line_pending",
            signals: {
              context: { state: "known", used_percent: 78 },
              activity: { last_tool: "apply_patch" },
            },
          },
        ],
        [
          "latin-short",
          {
            seat: "latin-short",
            state: "idle",
            host: "claude-code",
            user: "alice",
            instance: "1.3",
            title: "Web Console",
            title_by: "person",
          },
        ],
      ]);

      renderTerritoryCanvas({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: dom.el("territory-viewport") as never,
        graphHost: dom.el("territory-graph") as never,
        minimapEl: dom.el("canvas-minimap") as never,
        tooltipEl: dom.el("canvas-tooltip") as never,
        metaEl: dom.el("canvas-meta") as never,
        accountRailEl: dom.el("account-rail") as never,
        lineBadgesEl: dom.el("line-badges") as never,
        clearFocusBtn: dom.el("ctrl-clear-focus") as never,
        resetPosBtn: dom.el("ctrl-reset-pos") as never,
        objects,
        line: "team",
        rules: { star: { hub: "hub-cjk" } },
        messages: new Map(),
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "mac",
        me: "alice",
        localAccounts: [],
        lens: "flow",
        permActor: "__person__",
        permDryTarget: "",
        permDryVerdict: null,
        showRules: true,
        activeOnly: false,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: null,
        highlightAccount: null,
        expandedPools: new Set(),
        collabVisibility: new Map(),
        nodeOffsets: new Map(),
        primarySeats: new Set(["cjk-primary"]),
        wildcardDevices: new Set(),
        replyBlockedCauses: new Map(),
        getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
        onPanToSvg: () => {},
        onInteractionChange: () => {},
        onOffsetsChanged: () => {},
        onSelectSeat: () => {},
        onCustomizeAvatar: () => {},
        onClickOperator: () => {},
        onSelectPermActor: () => {},
        onInspectAirlock: () => {},
        onToggleNodeSelect: () => {},
        onPortConnect: () => {},
        onTogglePool: () => {},
        onCollapseAllPools: () => {},
        onToggleCollabVis: () => {},
        onHoverAccount: () => {},
        onClickAccount: () => {},
      });

      const seatNodes = dom.findAll(
        dom.el("territory-graph"),
        (n) => n.getAttribute("data-seat") !== null,
      );
      const findSeat = (name: string) =>
        seatNodes.find((n) => n.getAttribute("data-seat") === name);

      const shortNode = findSeat("latin-short");
      assert.ok(shortNode !== undefined);
      const shortName = dom.findAll(shortNode, (n) =>
        (n.attrs["class"] ?? "").includes("t-node-name"),
      )[0];
      assert.equal(shortName?.textContent, '"Web Console"');

      // CJK titles clip conservatively before the top-right host icon (and tighter when primary star is present)
      const cjkNoCtx = findSeat("cjk-no-ctx");
      assert.ok(cjkNoCtx !== undefined);
      const cjkNoCtxName = dom.findAll(cjkNoCtx, (n) =>
        (n.attrs["class"] ?? "").includes("t-node-name"),
      )[0];
      assert.ok(cjkNoCtxName !== undefined);
      assert.ok(cjkNoCtxName.textContent.endsWith('…"'));
      assert.ok(
        [...cjkNoCtxName.textContent].length <= 7,
        `expected CJK title clipped to <=4 CJK chars + quotes/ellipsis, got: ${cjkNoCtxName.textContent}`,
      );

      const cjkPrimary = findSeat("cjk-primary");
      assert.ok(cjkPrimary !== undefined);
      const cjkPrimaryName = dom.findAll(cjkPrimary, (n) =>
        (n.attrs["class"] ?? "").includes("t-node-name"),
      )[0];
      assert.ok(cjkPrimaryName !== undefined);
      assert.ok(
        [...cjkPrimaryName.textContent].length < [...cjkNoCtxName.textContent].length,
        `primary star card must reserve extra right clearance (${cjkPrimaryName.textContent} vs ${cjkNoCtxName.textContent})`,
      );

      // reply_blocked card without context % avoids duplicating "Receives only" over the "No reply" pill
      const noCtxTexts = dom
        .findAll(cjkNoCtx, (n) => n.tag === "text")
        .map((n) => n.textContent.trim());
      assert.ok(noCtxTexts.includes("No reply"));
      assert.ok(noCtxTexts.includes("working"));
      assert.equal(
        noCtxTexts.includes("Receives only"),
        false,
        `bottom-left subtitle must not collide with .t-reply-pill: ${JSON.stringify(noCtxTexts)}`,
      );

      // reply_blocked card with pair row + context % + tool omits overflowing tool name and spaces 3 text baselines >= 11px apart
      const primaryTexts = dom.findAll(
        cjkPrimary,
        (n) => n.tag === "text" && !(n.attrs["class"] ?? "").includes("t-reply-pill-txt"),
      );
      assert.equal(primaryTexts.length, 3);
      const ys = primaryTexts.map((n) => Number(n.attrs["y"]));
      assert.ok(
        (ys[1] ?? 0) - (ys[0] ?? 0) >= 11 && (ys[2] ?? 0) - (ys[1] ?? 0) >= 13,
        `expected non-overlapping vertical text baselines, got: ${JSON.stringify(ys)}`,
      );
      assert.equal(
        primaryTexts[2]?.textContent,
        "78%",
        "narrow reply_blocked context bar must omit tool prefix so text stays clear of Pending pill",
      );

      // 9-line overview exclamation glyph uses pure <path> wedge geometry >= 4.7 SVG units wide
      const nineIslands = Array.from({ length: 9 }, (_, i) => ({
        line: `line-${i + 1}`,
        mode: "star" as const,
        team: false,
        hubName: "lead",
        seats: [
          { seat: "lead", state: "working", instance: "1" },
          {
            seat: "gate",
            state: i % 2 === 0 ? "blocked" : "idle",
            instance: "2",
          },
        ],
        blockedCount: i % 2 === 0 ? 1 : 0,
        workingCount: 1,
        waitCount: 0,
        doneTasks: 0,
        totalTasks: 1,
      }));
      renderConstellationCosmos({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        viewportEl: dom.el("cosmos-viewport") as never,
        stageEl: dom.el("cosmos-stage") as never,
        tooltipEl: dom.el("cosmos-tooltip") as never,
        currentLine: "line-1",
        islands: nineIslands,
        resources: { devices: [], quotas: [] },
        offsets: new Map(),
        focusKey: null,
        onFocusChange: () => {},
        onSelectLine: () => {},
        onQuickDispatchLine: () => {},
      });
      const exclamations = dom.findAll(
        dom.el("cosmos-stage"),
        (n) => n.attrs["data-seat-shape"] === "exclamation",
      );
      assert.equal(exclamations.length, 5);
      for (const ex of exclamations) {
        const circles = dom.findAll(ex, (n) => n.tag === "circle");
        assert.equal(circles.length, 0, "exclamation glyph must contain zero <circle> nodes");
        const paths = dom.findAll(ex, (n) => n.tag === "path");
        const xs: number[] = [];
        const ysEx: number[] = [];
        for (const p of paths) {
          const d = p.attrs["d"] ?? "";
          for (const m of d.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)) {
            xs.push(Number(m[1]));
            ysEx.push(Number(m[2]));
          }
        }
        const spanW = Math.max(...xs) - Math.min(...xs);
        const spanH = Math.max(...ysEx) - Math.min(...ysEx);
        assert.ok(
          spanW >= 4.7 && spanH >= 11.5,
          `exclamation SVG span must stay bold under 9-line scaling (got ${spanW.toFixed(2)}x${spanH.toFixed(2)})`,
        );
      }
    } finally {
      dom.restore();
    }
  });

  describe("board warm context bar and wildcard device box marks (#814)", () => {
    it("renders the context bar for warm (65%..81%) seats in Needs you alongside critical seats", () => {
      const dom = installFakeDom([
        "territory-viewport",
        "territory-graph",
        "canvas-minimap",
        "canvas-tooltip",
        "canvas-meta",
        "account-rail",
        "line-badges",
        "attention-swimlane",
        "canvas-stage",
        "ctrl-clear-focus",
        "ctrl-reset-pos",
      ]);
      try {
        const ctxSignal = (pct: number) => ({
          state: "known",
          used_percent: pct,
          source: "statusline",
          observed_at: "2026-12-26T00:00:00Z",
        });
        const objs = new Map<string, Record<string, unknown>>([
          [
            "hub",
            { seat: "hub", user: "alice", device_name: "my-mac", state: "idle", instance: "i0" },
          ],
          [
            "warm-blocked",
            {
              seat: "warm-blocked",
              user: "alice",
              device_name: "my-mac",
              state: "blocked",
              instance: "i1",
              waiting_for: "Approve migration?",
              signals: { context: ctxSignal(72) },
            },
          ],
          [
            "healthy-blocked",
            {
              seat: "healthy-blocked",
              user: "alice",
              device_name: "my-mac",
              state: "blocked",
              instance: "i2",
              waiting_for: "Pick env?",
              signals: { context: ctxSignal(40) },
            },
          ],
          [
            "crit-work",
            {
              seat: "crit-work",
              user: "alice",
              device_name: "my-mac",
              state: "working",
              instance: "i3",
              signals: { context: ctxSignal(88) },
            },
          ],
          [
            "w1",
            { seat: "w1", user: "alice", device_name: "my-mac", state: "idle", instance: "i4" },
          ],
          [
            "w2",
            { seat: "w2", user: "alice", device_name: "my-mac", state: "idle", instance: "i5" },
          ],
          [
            "w3",
            { seat: "w3", user: "alice", device_name: "my-mac", state: "idle", instance: "i6" },
          ],
        ]);

        renderTerritoryCanvas({
          doc: dom.doc as never,
          viewportEl: dom.el("territory-viewport") as never,
          graphHost: dom.el("territory-graph") as never,
          minimapEl: dom.el("canvas-minimap") as never,
          tooltipEl: dom.el("canvas-tooltip") as never,
          metaEl: dom.el("canvas-meta") as never,
          accountRailEl: dom.el("account-rail") as never,
          lineBadgesEl: dom.el("line-badges") as never,
          clearFocusBtn: dom.el("ctrl-clear-focus") as never,
          resetPosBtn: dom.el("ctrl-reset-pos") as never,
          objects: objs,
          line: "my-fleet",
          rules: { version: 2, star: { hub: "hub" } },
          messages: new Map() as never,
          threads: new Map(),
          seenPairs: new Set(),
          localDevice: "my-mac",
          me: "alice",
          lens: "flow",
          permActor: "__person__",
          permDryVerdict: null,
          showRules: true,
          activeOnly: false,
          selectedSeat: null,
          selectedNodes: new Set(),
          highlightedThread: null,
          highlightAccount: null,
          expandedPools: new Set(),
          collabVisibility: new Map(),
          nodeOffsets: new Map(),
          renderRev: "r-warm-814",
          getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
          onPanToSvg: () => {},
          onInteractionChange: () => {},
          onOffsetsChanged: () => {},
          onSelectSeat: () => {},
          onClickOperator: () => {},
          onSelectPermActor: () => {},
          onInspectAirlock: () => {},
          onToggleNodeSelect: () => {},
          onPortConnect: () => {},
          onTogglePool: () => {},
          onToggleCollabVis: () => {},
          onHoverAccount: () => {},
          onClickAccount: () => {},
        });

        const graph = dom.el("territory-graph");
        const nodeOf = (seat: string) =>
          dom.findAll(graph, (n) => n.attrs["data-seat"] === seat)[0];
        const warmNode = nodeOf("warm-blocked");
        const critNode = nodeOf("crit-work");
        const healthyNode = nodeOf("healthy-blocked");
        assert.ok(warmNode && critNode && healthyNode);

        const warmBars = dom.findAll(warmNode, (n) =>
          (n.attrs["class"] ?? "").includes("t-ctx-fill"),
        );
        assert.equal(warmBars.length, 1, "warm (72%) in-place board card must render .t-ctx-fill");
        assert.ok((warmBars[0]?.attrs["class"] ?? "").includes("is-warm"));

        const critBars = dom.findAll(critNode, (n) =>
          (n.attrs["class"] ?? "").includes("t-ctx-fill"),
        );
        assert.equal(
          critBars.length,
          1,
          "critical (88%) in-place board card must render .t-ctx-fill",
        );
        assert.ok((critBars[0]?.attrs["class"] ?? "").includes("is-critical"));

        const healthyDots = dom.findAll(healthyNode, (n) =>
          (n.attrs["class"] ?? "").includes("t-ctx-health-dot"),
        );
        assert.equal(
          healthyDots.length,
          0,
          "healthy (40%) seat must not render warm/critical context dot",
        );
      } finally {
        dom.restore();
      }
    });

    it("infers remote wildcard computers from real { line, prefix } local.status entries and matching remote seats, with a plain-language title", () => {
      const dom = installFakeDom([
        "territory-viewport",
        "territory-graph",
        "canvas-minimap",
        "canvas-tooltip",
        "canvas-meta",
        "account-rail",
        "line-badges",
        "attention-swimlane",
        "canvas-stage",
        "ctrl-clear-focus",
        "ctrl-reset-pos",
      ]);
      try {
        // Real `local.status` shape (§4.14): `remote_wildcard_seats` has `{ line, prefix }` only.
        const pools = normalizeWildcardPools(
          {
            device_name: "my-mac",
            wildcard_seats: [
              { line: "my-fleet", prefix: "agent-", kind: "claude-code", hold: "held" },
              {
                line: "my-fleet",
                prefix: "refused-",
                kind: "dsh",
                hold: "refused",
                hold_problem: "name_taken",
              },
            ],
            remote_wildcard_seats: [
              { line: "my-fleet", prefix: "gpu-" },
              { line: "my-fleet", prefix: "tpu-" },
            ],
          },
          "my-fleet",
        );
        assert.equal(
          pools.find((p) => p.prefix === "gpu-")?.deviceName,
          null,
          "remote_wildcard_seats never carries device_name in local.status",
        );

        const objs = new Map<string, Record<string, unknown>>([
          ["hub", { seat: "hub", user: "alice", state: "idle", instance: "i0" }],
          [
            "gpu-worker",
            {
              seat: "gpu-worker",
              user: "alice",
              device_name: "linux-box",
              state: "working",
              instance: "i1",
            },
          ],
          [
            "plain-worker",
            {
              seat: "plain-worker",
              user: "alice",
              device_name: "plain-box",
              state: "idle",
              instance: "i2",
            },
          ],
        ]);

        const wcDevices = wildcardPrefixesByDevice(pools, objs.values(), {
          localDevice: "my-mac",
          me: "alice",
        });
        assert.deepEqual(
          [...wcDevices.entries()],
          [
            ["my-mac", ["agent-"]],
            ["linux-box", ["gpu-"]],
          ],
        );
        assert.equal(
          formatWildcardTagTitle(["gpu-"]),
          "Seats named gpu-… are started here when a message comes for them.",
        );
        assert.equal(
          formatWildcardTagTitle(["gpu-", "worker-"]),
          "Seats named gpu-… or worker-… are started here when a message comes for them.",
        );
        assert.equal(
          formatWildcardTagTitle(["gpu-", "worker-", "eval-"]),
          "Seats named gpu-…, worker-…, or eval-… are started here when a message comes for them.",
        );

        renderTerritoryCanvas({
          doc: dom.doc as never,
          viewportEl: dom.el("territory-viewport") as never,
          graphHost: dom.el("territory-graph") as never,
          minimapEl: dom.el("canvas-minimap") as never,
          tooltipEl: dom.el("canvas-tooltip") as never,
          metaEl: dom.el("canvas-meta") as never,
          accountRailEl: dom.el("account-rail") as never,
          lineBadgesEl: dom.el("line-badges") as never,
          clearFocusBtn: dom.el("ctrl-clear-focus") as never,
          resetPosBtn: dom.el("ctrl-reset-pos") as never,
          objects: objs,
          line: "my-fleet",
          rules: { version: 2, star: { hub: "hub" } },
          messages: new Map() as never,
          threads: new Map(),
          seenPairs: new Set(),
          localDevice: "my-mac",
          me: "alice",
          wildcardDevices: wcDevices,
          lens: "flow",
          permActor: "__person__",
          permDryVerdict: null,
          showRules: true,
          activeOnly: false,
          selectedSeat: null,
          selectedNodes: new Set(),
          highlightedThread: null,
          highlightAccount: null,
          expandedPools: new Set(),
          collabVisibility: new Map(),
          nodeOffsets: new Map(),
          renderRev: "r-wc-814",
          getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
          onPanToSvg: () => {},
          onInteractionChange: () => {},
          onOffsetsChanged: () => {},
          onSelectSeat: () => {},
          onAddAgent: () => {},
          onClickOperator: () => {},
          onSelectPermActor: () => {},
          onInspectAirlock: () => {},
          onToggleNodeSelect: () => {},
          onPortConnect: () => {},
          onTogglePool: () => {},
          onToggleCollabVis: () => {},
          onHoverAccount: () => {},
          onClickAccount: () => {},
        });

        const graph = dom.el("territory-graph");
        const macBox = dom.findAll(graph, (n) => n.attrs["data-encl"] === "my-mac")[0];
        const linuxBox = dom.findAll(graph, (n) => n.attrs["data-encl"] === "linux-box")[0];
        const plainBox = dom.findAll(graph, (n) => n.attrs["data-encl"] === "plain-box")[0];
        assert.ok(macBox && linuxBox && plainBox);

        assert.equal(macBox.attrs["data-has-wildcard"], "true");
        const macTag = dom.findAll(macBox, (n) =>
          (n.attrs["class"] ?? "").includes("t-encl-tag"),
        )[0];
        assert.equal(macTag?.textContent, "LOCAL · *");
        assert.equal(
          macTag?.attrs["title"],
          "Seats named agent-… are started here when a message comes for them.",
        );

        assert.equal(linuxBox.attrs["data-has-wildcard"], "true");
        const linuxTag = dom.findAll(linuxBox, (n) =>
          (n.attrs["class"] ?? "").includes("t-encl-tag"),
        )[0];
        assert.equal(linuxTag?.textContent, "RELAY · *");
        assert.equal(
          linuxTag?.attrs["title"],
          "Seats named gpu-… are started here when a message comes for them.",
        );
        const linuxSvgTitle = dom.findAll(
          linuxBox,
          (n) =>
            n.tag.toLowerCase() === "title" &&
            n.textContent.includes("Seats named gpu-… are started here"),
        )[0];
        assert.equal(
          linuxSvgTitle?.textContent,
          "Seats named gpu-… are started here when a message comes for them.",
        );
        assert.equal(
          dom.findAll(linuxBox, (n) => (n.attrs["class"] ?? "") === "t-encl-add").length,
          1,
          "remote computer box with wildcard seat must render .t-encl-add when onAddAgent is present",
        );

        // `tpu-` has no matching remote seat yet, and `plain-box` has none, so `plain-box` stays unmarked.
        assert.equal(plainBox.attrs["data-has-wildcard"], undefined);
        const plainTag = dom.findAll(plainBox, (n) =>
          (n.attrs["class"] ?? "").includes("t-encl-tag"),
        )[0];
        assert.equal(plainTag?.textContent, "RELAY");
        assert.equal(plainTag?.attrs["title"], undefined);
        assert.equal(
          dom.findAll(plainBox, (n) => (n.attrs["class"] ?? "") === "t-encl-add").length,
          0,
          "remote computer box without wildcard seat must not render .t-encl-add",
        );
      } finally {
        dom.restore();
      }
    });

    it("leaves every remote computer box unmarked when remote_wildcard_seats has no matching remote seat yet", () => {
      const dom = installFakeDom([
        "territory-viewport",
        "territory-graph",
        "canvas-minimap",
        "canvas-tooltip",
        "canvas-meta",
        "account-rail",
        "line-badges",
        "attention-swimlane",
        "canvas-stage",
        "ctrl-clear-focus",
        "ctrl-reset-pos",
      ]);
      try {
        const pools = normalizeWildcardPools(
          {
            device_name: "my-mac",
            wildcard_seats: [],
            remote_wildcard_seats: [{ line: "my-fleet", prefix: "gpu-" }],
          },
          "my-fleet",
        );
        const objs = new Map<string, Record<string, unknown>>([
          ["hub", { seat: "hub", user: "alice", state: "idle", instance: "i0" }],
          [
            "build-worker",
            {
              seat: "build-worker",
              user: "alice",
              device_name: "linux-box",
              state: "idle",
              instance: "i1",
            },
          ],
          // Exact prefix match (`seat === prefix`) is not a wildcard child (§4.8 requires >=1 char more).
          [
            "gpu-",
            {
              seat: "gpu-",
              user: "alice",
              device_name: "other-box",
              state: "idle",
              instance: "i2",
            },
          ],
        ]);

        const wcDevices = wildcardPrefixesByDevice(pools, objs.values(), {
          localDevice: "my-mac",
          me: "alice",
        });
        assert.equal(wcDevices.size, 0);

        renderTerritoryCanvas({
          doc: dom.doc as never,
          viewportEl: dom.el("territory-viewport") as never,
          graphHost: dom.el("territory-graph") as never,
          minimapEl: dom.el("canvas-minimap") as never,
          tooltipEl: dom.el("canvas-tooltip") as never,
          metaEl: dom.el("canvas-meta") as never,
          accountRailEl: dom.el("account-rail") as never,
          lineBadgesEl: dom.el("line-badges") as never,
          clearFocusBtn: dom.el("ctrl-clear-focus") as never,
          resetPosBtn: dom.el("ctrl-reset-pos") as never,
          objects: objs,
          line: "my-fleet",
          rules: { version: 2, star: { hub: "hub" } },
          messages: new Map() as never,
          threads: new Map(),
          seenPairs: new Set(),
          localDevice: "my-mac",
          me: "alice",
          wildcardDevices: wcDevices,
          lens: "flow",
          permActor: "__person__",
          permDryVerdict: null,
          showRules: true,
          activeOnly: false,
          selectedSeat: null,
          selectedNodes: new Set(),
          highlightedThread: null,
          highlightAccount: null,
          expandedPools: new Set(),
          collabVisibility: new Map(),
          nodeOffsets: new Map(),
          renderRev: "r-wc-none-814",
          getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
          onPanToSvg: () => {},
          onInteractionChange: () => {},
          onOffsetsChanged: () => {},
          onSelectSeat: () => {},
          onClickOperator: () => {},
          onSelectPermActor: () => {},
          onInspectAirlock: () => {},
          onToggleNodeSelect: () => {},
          onPortConnect: () => {},
          onTogglePool: () => {},
          onToggleCollabVis: () => {},
          onHoverAccount: () => {},
          onClickAccount: () => {},
        });

        const graph = dom.el("territory-graph");
        for (const name of ["my-mac", "linux-box", "other-box"]) {
          const box = dom.findAll(graph, (n) => n.attrs["data-encl"] === name)[0];
          assert.ok(box, `expected enclosure for ${name}`);
          assert.equal(box.attrs["data-has-wildcard"], undefined);
          const tag = dom.findAll(box, (n) => (n.attrs["class"] ?? "").includes("t-encl-tag"))[0];
          assert.ok(!tag?.textContent.includes("*"), `${name} tag must not carry · *`);
        }
      } finally {
        dom.restore();
      }
    });
  });

  describe("unknown seat state is never mislabeled as offline (spec §4.7 / §4.14)", () => {
    it("distinguishes live/unreported unknown seats from holder_offline/offline across labels, stars, avatars, and Seat Details", () => {
      assert.equal(SEAT_STATE_TEXT["unknown"], "unknown");

      const liveJoined = {
        seat: "ui",
        state: "unknown",
        host: "antigravity",
        instance: "inst-ui-1",
        user: "alice",
        remote_reason: null,
      };
      const localUnreported = {
        seat: "dev",
        state: "unknown",
        host: "claude-code",
        instance: null,
        user: "alice",
        remote_reason: null,
      };
      const remoteNotReported = {
        seat: "remote-a",
        state: "unknown",
        host: "codex",
        instance: null,
        user: "alice",
        device_name: "office-box",
        remote_reason: "not_reported",
      };
      const remoteHolderOffline = {
        seat: "remote-b",
        state: "unknown",
        host: "codex",
        instance: null,
        user: "alice",
        device_name: "office-box",
        remote_reason: "holder_offline",
      };
      const remoteOffline = {
        seat: "remote-c",
        state: "unknown",
        host: "codex",
        instance: null,
        user: "alice",
        device_name: "office-box",
        remote_reason: "offline",
      };

      assert.equal(isSeatOffline(liveJoined, "unknown"), false);
      assert.equal(isSeatOffline(localUnreported, "unknown"), false);
      assert.equal(isSeatOffline(remoteNotReported, "unknown"), false);
      assert.equal(isSeatOffline(remoteHolderOffline, "unknown"), true);
      assert.equal(isSeatOffline(remoteOffline, "unknown"), true);
      assert.equal(isSeatOffline({ state: "offline" }, "offline"), true);

      assert.equal(seatStateLabel(liveJoined, "unknown"), "joined");
      assert.equal(seatStateLabel(localUnreported, "unknown"), "unknown");
      assert.equal(seatStateLabel(remoteNotReported, "unknown"), "not reported");
      assert.equal(seatStateLabel(remoteHolderOffline, "unknown"), "offline");
      assert.equal(seatStateLabel(remoteOffline, "unknown"), "offline");

      // Island interior treats live joined unknown seat as bright idle, not dimmed waiting
      assert.equal(seatVisualState(liveJoined), "idle");
      assert.equal(seatVisualState(remoteHolderOffline), "waiting");
      assert.equal(seatVisualState(localUnreported), "waiting");

      // Avatar keeps full color & brightness for state:"unknown" while dimming/sleeping state:"offline"
      const dom = installFakeDom([
        "seat-drawer",
        "drawer-backdrop",
        "drawer-tabs",
        "drawer-tab-overview",
        "drawer-tab-transcript",
        "drawer-tx-badge",
        "drawer-overview-pane",
        "drawer-transcript-pane",
        "drawer-describe-sec",
        "drawer-ephemeral-sec",
        "drawer-question-sec",
        "drawer-health-sec",
        "drawer-bg-sec",
        "drawer-steps-sec",
        "drawer-steps",
        "drawer-stats-sec",
        "drawer-queue-cnt",
        "drawer-queue",
        "drawer-lost",
        "drawer-detail",
        "drawer-result-sec",
        "drawer-tx-filters",
        "drawer-tx-scope",
        "drawer-tx-broken",
        "drawer-tx-notice",
        "drawer-tx-list",
        "drawer-tx-rail",
        "drawer-host-ic",
        "drawer-seat-name",
        "drawer-seat-state",
        "drawer-seat-sub",
        "drawer-actions",
        "drawer-composer",
        "drawer-compose-warn",
        "drawer-compose-perm-note",
        "drawer-sent-list",
        "drawer-fanout-bar",
        "drawer-attach-tray",
        "drawer-ref-popover",
        "drawer-compose-file",
        "drawer-compose-input",
        "drawer-compose-now-note",
        "drawer-compose-hint",
        "drawer-compose-attach",
        "drawer-compose-at",
        "drawer-compose-delivery",
        "drawer-compose-turn",
        "drawer-compose-now",
        "drawer-compose-send",
      ]);
      try {
        const cfg = { ...getSeatAvatar("ui"), eyewear: "sunglasses" as const };
        const docRef = (
          globalThis as unknown as { document: Parameters<typeof createAvatarMedallion>[0] }
        ).document;
        const liveAv = createAvatarMedallion(docRef, cfg, { size: 32, state: "unknown" });
        const offAv = createAvatarMedallion(docRef, cfg, { size: 32, state: "offline" });
        const serializeAttrs = (node: unknown): string => {
          const n = node as { attrs?: Record<string, string>; childNodes?: unknown[] };
          const pairs = n.attrs
            ? Object.entries(n.attrs)
                .map(([k, v]) => `${k}=${v}`)
                .join(" ")
            : "";
          return `${pairs};${(n.childNodes ?? []).map(serializeAttrs).join(";")}`;
        };
        const liveStr = serializeAttrs(liveAv);
        const offStr = serializeAttrs(offAv);
        assert.equal(liveStr.includes("opacity=0.35"), false, "unknown avatar must not dim");
        assert.equal(
          liveStr.includes("translate(0 9)"),
          false,
          "unknown avatar must not duck asleep",
        );
        assert.equal(offStr.includes("opacity=0.35"), true, "offline avatar should dim");
        assert.equal(offStr.includes("translate(0 9)"), true, "offline avatar should duck asleep");

        // Seat Drawer state pill shows honest label ("joined" / "unknown" / "offline")
        const objects = new Map<string, Record<string, unknown>>([
          ["ui", liveJoined],
          ["dev", localUnreported],
          ["remote-b", remoteHolderOffline],
        ]);
        const page = {
          connected: true,
          me: "alice",
          localDevice: "macbook",
          line: "batolin",
          queueLine: null as string | null,
          queueSeat: null as string | null,
          queueTickets: latestOnly(),
          drawerTab: "overview",
          transcriptId: null as string | null,
          transcriptSeat: null as string | null,
          transcriptEntries: [],
          transcriptError: null,
          transcriptFilter: "chat",
          status: { objects },
          messages: new Map(),
          threads: new Map(),
          allLines: new Map(),
          rules: null,
          rulesText: "",
          localRawStatus: { adapters: [{ host: "antigravity", transcript: true }] },
          rejectedMessages: new Map(),
          handedMessages: new Map(),
          turnEndedByMsg: new Map(),
          sentBySeat: new Map(),
          cannotAnswerByLine: new Map(),
        };
        const ctrl = createSeatDrawerController({
          page: page as never,
          el: (id: string) => dom.el(id) as never,
          ask: async () => ({ ok: true, result: [] }),
          sendWs: () => true,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: async () => true,
          showReceipt: () => {},
          recordHistory: () => {},
          draw: () => {},
        });
        ctrl.openSeatDrawer("ui", { line: "batolin" });
        assert.equal(dom.el("drawer-seat-state").textContent, "joined");
        ctrl.openSeatDrawer("dev", { line: "batolin" });
        assert.equal(dom.el("drawer-seat-state").textContent, "unknown");
        ctrl.openSeatDrawer("remote-b", { line: "batolin" });
        assert.equal(dom.el("drawer-seat-state").textContent, "offline");
        ctrl.closeDrawer();
      } finally {
        dom.restore();
      }
    });
  });

  describe("overview island a11y & need-you wording, timeline size preference, and narrow Threads scroll (#643, #730, #499)", () => {
    it("renders focusable overview islands with keyboard Enter/Space actions, 'need you' labels, touch CSS, and no dead .c-seat-overflow rule", () => {
      const css = readFileSync(new URL("app.css", PAGE), "utf8");
      assert.equal(css.includes(".c-seat-overflow"), false, "dead .c-seat-overflow rule removed");
      assert.equal(css.includes(".attn-swimlane"), false, "retired .attn-swimlane rules removed");
      assert.equal(css.includes(".t-ghost-slot"), false, "retired .t-ghost-slot rules removed");
      const html = Buffer.from(uiAssets().get("")?.body ?? "").toString("utf8");
      assert.equal(
        html.includes("attention-swimlane"),
        false,
        "retired #attention-swimlane slot removed from index HTML",
      );
      assert.ok(
        css.includes("@media (hover: none), (pointer: coarse)"),
        "touch screens reveal .c-isl-actions without hover",
      );

      const dom = installFakeDom(["cosmos-viewport", "cosmos-stage", "canvas-tooltip"]);
      try {
        const selectedLines: string[] = [];
        const jumpedLines: string[] = [];
        const editedLines: string[] = [];
        let createdCount = 0;

        renderConstellationCosmos({
          doc: dom.doc as never,
          stageEl: dom.el("cosmos-stage") as never,
          viewportEl: dom.el("cosmos-viewport") as never,
          tooltipEl: dom.el("canvas-tooltip") as never,
          currentLine: "one-wait",
          islands: [
            {
              line: "one-wait",
              displayName: "Core Ops",
              mode: "star",
              team: false,
              hubName: "orch",
              seats: [{ seat: "orch", state: "idle", instance: "1.1" }],
              blockedCount: 0,
              workingCount: 0,
              waitCount: 1,
              doneTasks: 0,
              totalTasks: 1,
            },
            {
              line: "two-wait",
              mode: "mesh",
              team: true,
              hubName: null,
              seats: [
                { seat: "a", state: "working", instance: "1.2" },
                { seat: "b", state: "stopped", instance: null },
              ],
              blockedCount: 0,
              workingCount: 1,
              waitCount: 2,
              doneTasks: 1,
              totalTasks: 3,
            },
            {
              line: "my-fleet",
              mode: "star",
              team: false,
              hubName: "orch",
              seats: [
                { seat: "orch", state: "working", instance: "1.1" },
                { seat: "ui", state: "working", instance: "1.2" },
                { seat: "build", state: "working", instance: "1.3" },
                { seat: "ios", state: "blocked", instance: "1.4" },
                { seat: "api", state: "failed", instance: "1.5" },
                { seat: "copy", state: "idle", instance: "1.6" },
                { seat: "dsh-qa", state: "idle", instance: "1.7" },
                { seat: "docs", state: "idle", instance: "1.8" },
                { seat: "sec", state: "stopped", instance: null },
              ],
              blockedCount: 2,
              workingCount: 3,
              waitCount: 4,
              doneTasks: 2,
              totalTasks: 6,
            },
          ],
          resources: { devices: [], quotas: [] },
          offsets: new Map(),
          focusKey: null,
          onFocusChange: () => {},
          onSelectLine: (ln) => selectedLines.push(ln),
          onQuickDispatchLine: (ln) => jumpedLines.push(ln),
          onEditProject: (ln) => editedLines.push(ln),
          onCreateProject: () => {
            createdCount += 1;
          },
        });

        const stage = dom.el("cosmos-stage");
        const oneIsl = dom.findAll(stage, (n) => n.attrs["data-const-line"] === "one-wait")[0];
        const twoIsl = dom.findAll(stage, (n) => n.attrs["data-const-line"] === "two-wait")[0];
        const fleetIsl = dom.findAll(stage, (n) => n.attrs["data-const-line"] === "my-fleet")[0];
        const addIsl = dom.findAll(stage, (n) => n.attrs["data-cosmos-add"] === "1")[0];
        assert.ok(oneIsl && twoIsl && fleetIsl && addIsl);

        // Long multi-part meta ("9 seats · 3 busy · 4 need you") wraps onto 2 balanced <tspan> rows
        // so wider system fonts (such as Linux DejaVu/Liberation Sans) never truncate with "…"
        assert.deepEqual(splitIslandMetaBits(["9 seats", "3 busy", "4 need you"]), [
          "9 seats · 3 busy",
          "4 need you",
        ]);
        const fleetMeta = dom.findAll(
          fleetIsl,
          (n) => (n.attrs["class"] ?? "") === "c-isl-meta",
        )[0];
        assert.ok(fleetMeta);
        const fleetMetaSpans = dom.findAll(fleetMeta, (n) => n.tag === "tspan");
        assert.equal(fleetMetaSpans.length, 2);
        const fleetMetaText = fleetMetaSpans.map((n) => n.textContent).join("");
        assert.equal(fleetMetaText, "9 seats · 3 busy 4 need you");
        assert.equal(fleetMetaText.includes("…"), false);

        // Focusable with accessible names, Enter-to-open hint, and unambiguous "1 needs you" / "2 need you" text
        assert.equal(oneIsl.attrs["tabindex"], "0");
        assert.ok((oneIsl.attrs["aria-label"] ?? "").includes("1 needs you"));
        assert.ok((oneIsl.attrs["aria-label"] ?? "").endsWith(", press Enter to open"));
        assert.equal((oneIsl.attrs["aria-label"] ?? "").includes("1 wait"), false);
        assert.equal(twoIsl.attrs["tabindex"], "0");
        assert.ok((twoIsl.attrs["aria-label"] ?? "").includes("2 need you"));
        assert.ok((twoIsl.attrs["aria-label"] ?? "").endsWith(", press Enter to open"));
        assert.equal((twoIsl.attrs["aria-label"] ?? "").includes("2 wait"), false);
        assert.ok((fleetIsl.attrs["aria-label"] ?? "").endsWith(", press Enter to open"));

        // Keyboard Enter on island selects line; Enter on Jump / Edit / New line triggers each action
        const fireKey = (el: FakeEl, key: string) => {
          el.listeners["keydown"]?.[0]?.({
            key,
            target: el,
            preventDefault: () => {},
            stopPropagation: () => {},
          } as never);
        };
        fireKey(oneIsl, "Enter");
        assert.deepEqual(selectedLines, ["one-wait"]);

        const jumpBtn = dom.findAll(oneIsl, (n) =>
          (n.attrs["class"] ?? "").includes("cc-quick-btn"),
        )[0];
        const editBtn = dom.findAll(oneIsl, (n) =>
          (n.attrs["class"] ?? "").includes("c-isl-edit"),
        )[0];
        assert.ok(jumpBtn && editBtn);
        assert.equal(jumpBtn.attrs["tabindex"], "0");
        assert.equal(editBtn.attrs["tabindex"], "0");
        fireKey(jumpBtn, "Enter");
        fireKey(editBtn, " ");
        fireKey(addIsl, "Enter");
        assert.deepEqual(jumpedLines, ["one-wait"]);
        assert.deepEqual(editedLines, ["one-wait"]);
        assert.equal(createdCount, 1);
      } finally {
        dom.restore();
      }
    });

    it("defaults unset timeline size preference to compact and scrolls narrow stacked Threads into view on selection", () => {
      assert.equal(TIMELINE_SIZE_PREF_KEY, "batolin.ui.timelineSize");
      assert.equal(parseTimelineSizePref(null), "compact");
      assert.equal(parseTimelineSizePref(undefined), "compact");
      assert.equal(parseTimelineSizePref(""), "compact");
      assert.equal(parseTimelineSizePref("bogus"), "compact");
      assert.equal(parseTimelineSizePref("compact"), "compact");
      assert.equal(parseTimelineSizePref("normal"), "normal");
      assert.equal(parseTimelineSizePref("expanded"), "expanded");

      let scrolledCalls = 0;
      const makeEnv = (winW: number, topOffset: number) => {
        const collabEl = {
          ownerDocument: { defaultView: { innerWidth: winW } },
          getBoundingClientRect: () => ({ top: 64, bottom: 800, height: 736 }),
          scrollTop: 0,
        };
        const threadEl = {
          getBoundingClientRect: () => ({
            top: 64 + topOffset,
            bottom: 64 + topOffset + 460,
            height: 460,
          }),
          scrollIntoView: () => {
            scrolledCalls += 1;
          },
        };
        return { collabEl, threadEl };
      };

      // Wide side-by-side desktop (1360px, topOffset=0): does NOT scroll
      const wide = makeEnv(1360, 0);
      assert.equal(
        revealSelectedThreadOnNarrow(wide.collabEl as never, wide.threadEl as never),
        false,
      );
      assert.equal(scrolledCalls, 0);

      // Narrow single-column mobile/window (420px): scrolls thread section into view
      const narrow = makeEnv(420, 620);
      assert.equal(
        revealSelectedThreadOnNarrow(narrow.collabEl as never, narrow.threadEl as never),
        true,
      );
      assert.equal(scrolledCalls, 1);
    });

    it("coalesces rapid seat.transcript.follow entry bursts within TX_STREAM_THROTTLE_MS, preserves fold & scroll state, and flushes/cleans timers on lifecycle transitions", async (t) => {
      t.mock.timers.enable({
        apis: ["Date", "setTimeout"],
        now: Date.parse("2026-12-27T12:00:00Z"),
      });
      const dom = installFakeDom([
        "seat-drawer",
        "drawer-backdrop",
        "triage-dock",
        "drawer-tabs",
        "drawer-tab-slider",
        "drawer-tab-overview",
        "drawer-tab-transcript",
        "drawer-overview-pane",
        "drawer-transcript-pane",
        "drawer-host-ic",
        "drawer-seat-name",
        "drawer-seat-state",
        "drawer-seat-sub",
        "drawer-actions",
        "drawer-describe-sec",
        "drawer-question-sec",
        "drawer-health-sec",
        "drawer-bg-sec",
        "drawer-steps-sec",
        "drawer-steps",
        "drawer-result-sec",
        "drawer-detail",
        "drawer-ephemeral-sec",
        "drawer-queue",
        "drawer-queue-cnt",
        "drawer-lost",
        "drawer-tx-list",
        "drawer-tx-notice",
        "drawer-tx-broken",
        "drawer-tx-badge",
        "drawer-tx-scope",
        "drawer-tx-filters",
        "drawer-composer",
        "drawer-compose-warn",
        "drawer-compose-perm-note",
        "drawer-sent-list",
        "drawer-fanout-bar",
        "drawer-attach-tray",
        "drawer-ref-popover",
        "drawer-compose-file",
        "drawer-compose-input",
        "drawer-compose-now-note",
        "drawer-compose-attach",
        "drawer-compose-at",
        "drawer-compose-delivery",
        "drawer-compose-turn",
        "drawer-compose-now",
        "drawer-compose-hint",
        "drawer-compose-send",
      ]);
      try {
        const frames: Record<string, unknown>[] = [];
        const objects = new Map<string, Record<string, unknown>>([
          [
            "dev",
            {
              seat: "dev",
              host: "claude-code",
              state: "working",
              user: "alice",
              instance: "1.1",
              session_id: "s1",
            },
          ],
          [
            "other",
            {
              seat: "other",
              host: "claude-code",
              state: "idle",
              user: "alice",
              instance: "1.2",
              session_id: "s2",
            },
          ],
        ]);
        const page: Record<string, unknown> = {
          line: "default",
          connected: true,
          nextId: 1,
          me: "alice",
          localDevice: "mac",
          status: { objects },
          allLines: new Map(),
          queueSeat: null,
          queueLine: null,
          drawerTab: "transcript",
          triageOpen: false,
          transcriptId: null,
          transcriptSeat: null,
          transcriptEntries: [],
          transcriptError: null,
          transcriptFilter: "chat",
          queueTickets: { begin: () => 1, current: () => true },
          capabilities: { supportsApiV1: true },
          localRawStatus: { adapters: [{ host: "claude-code", transcript: true }] },
        };

        const txList = dom.el("drawer-tx-list") as unknown as {
          replaceChildren: (...ns: unknown[]) => void;
          scrollTop: number;
          scrollHeight?: number;
          clientHeight?: number;
        };
        txList.scrollHeight = 900;
        txList.clientHeight = 300;
        let listRenders = 0;
        const origReplace = txList.replaceChildren.bind(txList);
        txList.replaceChildren = (...ns: unknown[]) => {
          listRenders += 1;
          origReplace(...ns);
        };

        const drawer = createSeatDrawerController({
          page: page as never,
          el: dom.el as never,
          ask: (async () => ({ ok: true as const, result: [] })) as never,
          sendWs: (f) => {
            frames.push(f);
            return true;
          },
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          draw: () => {},
        });

        drawer.openSeatDrawer("dev", { tab: "transcript" });
        const afterOpenRenders = listRenders;

        // 1. Pre-synced replay of 20 historical entries + synced coalesces into 1 DOM render
        for (let i = 1; i <= 20; i++) {
          drawer.transcriptEvent({
            event: "entry",
            entry: {
              at: new Date(Date.now() + i * 100).toISOString(),
              kind: i === 1 ? "batolin" : "tool_call",
              ...(i > 1 ? { tool: "read_file" } : {}),
              text: `history-${i}`,
            },
          });
        }
        assert.equal(
          listRenders,
          afterOpenRenders,
          "initial tail entries before synced do not rebuild DOM one by one",
        );
        drawer.transcriptEvent({ event: "synced" });
        assert.equal(
          listRenders,
          afterOpenRenders + 1,
          "synced renders the 20-entry tail in 1 pass",
        );

        // Open a <details> fold and scroll user up (`scrollTop = 120`, far from bottom 900 - 300)
        const fold = dom.findAll(dom.el("drawer-tx-list"), (n) => n.tag === "details")[0];
        assert.ok(fold !== undefined);
        fold.open = true;
        txList.scrollTop = 120;

        // 2. Live burst of 20 rapid entries arriving 2ms apart (< 85ms window):
        //    only 1 leading render + 1 trailing render (= 2 total instead of 20)!
        const beforeBurstRenders = listRenders;
        for (let i = 1; i <= 20; i++) {
          if (i > 1) t.mock.timers.tick(2);
          drawer.transcriptEvent({
            event: "entry",
            entry: {
              at: new Date(Date.now() + 5000 + i * 10).toISOString(),
              kind: i === 20 ? "assistant" : "tool_call",
              ...(i < 20 ? { tool: "grep" } : {}),
              text: `burst-entry-${i}`,
            },
          });
        }
        assert.equal(
          listRenders - beforeBurstRenders,
          1,
          "entries #2..#20 within 85ms window must coalesce behind the single leading render",
        );
        t.mock.timers.tick(TX_STREAM_THROTTLE_MS);
        assert.equal(
          listRenders - beforeBurstRenders,
          2,
          "20 rapid entries render in 2 passes total (1 leading + 1 coalesced trailing)",
        );
        const allDomText = dom
          .findAll(dom.el("drawer-tx-list"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(allDomText.includes("burst-entry-20"), "final streamed content is complete");
        const foldAfter = dom.findAll(dom.el("drawer-tx-list"), (n) => n.tag === "details")[0];
        assert.equal(foldAfter?.open, true, "#622 expanded fold state preserved across burst");
        assert.equal(txList.scrollTop, 120, "scrolled-up position preserved without jumping");

        // 3. Pending entries flush immediately on disconnect and leave zero stray timers
        t.mock.timers.tick(TX_STREAM_THROTTLE_MS + 10);
        const beforeDisc = listRenders;
        drawer.transcriptEvent({
          event: "entry",
          entry: { at: new Date().toISOString(), kind: "assistant", text: "lead-before-disc" },
        });
        t.mock.timers.tick(5);
        drawer.transcriptEvent({
          event: "entry",
          entry: { at: new Date().toISOString(), kind: "assistant", text: "buffered-before-disc" },
        });
        assert.equal(listRenders - beforeDisc, 1);
        page["connected"] = false;
        drawer.disconnected();
        assert.equal(
          listRenders - beforeDisc,
          2,
          "disconnected() immediately flushes buffered entry",
        );
        const afterDiscText = dom
          .findAll(dom.el("drawer-tx-list"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(afterDiscText.includes("buffered-before-disc"));
        const settledRenders = listRenders;
        t.mock.timers.tick(5_000);
        assert.equal(
          listRenders,
          settledRenders,
          "no leaked throttle timer fires after disconnect",
        );

        // 4. Seat switch / closeDrawer cancels any pending throttle timer cleanly
        page["connected"] = true;
        drawer.openSeatDrawer("other", { tab: "transcript" });
        drawer.transcriptEvent({ event: "synced" });
        const beforeClose = listRenders;
        drawer.transcriptEvent({
          event: "entry",
          entry: { at: new Date().toISOString(), kind: "assistant", text: "other-1" },
        });
        t.mock.timers.tick(5);
        drawer.transcriptEvent({
          event: "entry",
          entry: { at: new Date().toISOString(), kind: "assistant", text: "other-2" },
        });
        drawer.closeDrawer();
        const afterClose = listRenders;
        assert.equal(afterClose - beforeClose, 1);
        t.mock.timers.tick(5_000);
        assert.equal(listRenders, afterClose, "closeDrawer() cancels pending throttle timer");
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        dom.restore();
      }
    });

    it("distinguishes non-sandboxed permission modes (OpenCode Mode: read-only) from OS sandboxes and collapses no-transcript hosts to a single-column drawer", async () => {
      const fullAdapters = [
        {
          host: "opencode",
          accounts: "single",
          instances: "per_batch",
          permission_modes: ["read-only", "edit", "full"],
          default_permission_mode: "read-only",
          read_only_permission_modes: ["read-only"],
          session_permission_modes: ["read-only"],
          guarded_write_modes: ["edit"],
          skip_permission_modes: ["full"],
          seat_socket_modes: ["read-only", "edit", "full"],
          seat_socket_for: "tool",
          transcript: false,
        },
        {
          host: "codex",
          accounts: "config_dir",
          instances: "per_batch",
          permission_modes: ["read-only", "workspace-write", "danger-full-access"],
          sandbox_write_modes: ["workspace-write"],
          seat_socket_modes: ["read-only", "workspace-write"],
          default_permission_mode: "read-only",
          transcript: true,
        },
      ];
      // Also test minimal wire shape from local/process.ts (without transcript or seat_socket_for)
      const wireAdapters = [
        {
          host: "opencode",
          accounts: "single",
          instances: "per_batch",
          permission_modes: ["read-only", "edit", "full"],
          skip_permission_modes: ["full"],
          session_permission_modes: ["read-only"],
        },
        {
          host: "codex",
          accounts: "config_dir",
          instances: "per_batch",
          permission_modes: ["read-only", "workspace-write", "danger-full-access"],
          skip_permission_modes: ["danger-full-access"],
          session_permission_modes: ["read-only"],
        },
      ];

      // 1. OpenCode never fabricates a mode when unreported, and reports isSandbox: false for read-only / edit / full
      assert.equal(
        resolveSeatSandbox(
          { seat: "oc", host: "opencode", state: "idle" },
          { adapters: fullAdapters },
        ),
        null,
      );
      for (const adSet of [fullAdapters, wireAdapters, []]) {
        for (const mode of ["read-only", "edit", "full"]) {
          assert.deepEqual(
            resolveSeatSandbox(
              { seat: "oc", host: "opencode", permission_mode: mode },
              { adapters: adSet },
            ),
            { mode, isSandbox: false },
            `OpenCode ${mode} must be a permission mode (not a sandbox)`,
          );
        }
        assert.deepEqual(
          resolveSeatSandbox(
            { seat: "cx", host: "codex", permission_mode: "read-only" },
            { adapters: adSet },
          ),
          { mode: "read-only", isSandbox: true },
          "Codex read-only remains an OS sandbox",
        );
      }

      const ocRow = seatRow(
        {
          seat: "oc",
          state: "idle",
          host: "opencode",
          permission_mode: "read-only",
          reply_blocked: "platform",
          instance: "1.1",
          undelivered: 0,
          unconfirmed: 0,
          usage: [],
          waiting_for: null,
          launcher: null,
        } as never,
        { line: "default", adapters: fullAdapters },
      );
      assert.ok(
        ocRow.cells.some(([k, v]) => k === "permission mode" && v === "read-only"),
        "seatRow labels OpenCode read-only as 'permission mode', never 'sandbox'",
      );
      assert.equal(
        ocRow.cells.some(([k]) => k === "sandbox"),
        false,
      );
      const replyCell = ocRow.cells.find(([k]) => k === "reply")?.[1] ?? "";
      assert.match(replyCell, /this system has no such endpoint/);
      assert.doesNotMatch(replyCell, /sandbox/);

      // 2. Seat Drawer layout: collapses cleanly for both `transcript: false` AND runtime `not_available`
      const dom = installFakeDom([
        "seat-drawer",
        "drawer-backdrop",
        "triage-dock",
        "drawer-tabs",
        "drawer-tab-slider",
        "drawer-tab-overview",
        "drawer-tab-transcript",
        "drawer-overview-pane",
        "drawer-transcript-pane",
        "drawer-host-ic",
        "drawer-seat-name",
        "drawer-seat-state",
        "drawer-seat-sub",
        "drawer-actions",
        "drawer-describe-sec",
        "drawer-question-sec",
        "drawer-health-sec",
        "drawer-bg-sec",
        "drawer-steps-sec",
        "drawer-steps",
        "drawer-result-sec",
        "drawer-detail",
        "drawer-ephemeral-sec",
        "drawer-queue",
        "drawer-queue-cnt",
        "drawer-lost",
        "drawer-tx-list",
        "drawer-tx-notice",
        "drawer-tx-broken",
        "drawer-tx-badge",
        "drawer-tx-scope",
        "drawer-tx-filters",
        "drawer-composer",
        "drawer-compose-warn",
        "drawer-compose-perm-note",
        "drawer-sent-list",
        "drawer-fanout-bar",
        "drawer-attach-tray",
        "drawer-ref-popover",
        "drawer-compose-file",
        "drawer-compose-input",
        "drawer-compose-now-note",
        "drawer-compose-attach",
        "drawer-compose-at",
        "drawer-compose-delivery",
        "drawer-compose-turn",
        "drawer-compose-now",
        "drawer-compose-hint",
        "drawer-compose-send",
      ]);
      try {
        // Put `#drawer-health-sec` inside `#drawer-overview-pane` as in real DOM
        dom.el("drawer-overview-pane").append(dom.el("drawer-health-sec"));

        const frames: Record<string, unknown>[] = [];
        const objects = new Map<string, Record<string, unknown>>([
          [
            "oc-declared",
            {
              seat: "oc-declared",
              host: "opencode",
              state: "idle",
              user: "alice",
              permission_mode: "read-only",
              instance: "1.1",
              session_id: "s1",
            },
          ],
          [
            "acp-wire",
            {
              seat: "acp-wire",
              host: "wire-no-tx",
              state: "idle",
              user: "alice",
              instance: "1.2",
              session_id: "s2",
            },
          ],
          [
            "cx-seat",
            {
              seat: "cx-seat",
              host: "codex",
              state: "idle",
              user: "alice",
              permission_mode: "read-only",
              instance: "1.3",
              session_id: "s3",
            },
          ],
        ]);
        const page: Record<string, unknown> = {
          line: "default",
          connected: true,
          nextId: 1,
          me: "alice",
          localDevice: "mac",
          status: { objects },
          allLines: new Map(),
          queueSeat: null,
          queueLine: null,
          drawerTab: "overview",
          triageOpen: false,
          transcriptId: null,
          transcriptSeat: null,
          transcriptEntries: [],
          transcriptError: null,
          transcriptFilter: "chat",
          queueTickets: { begin: () => 1, current: () => true },
          capabilities: { supportsApiV1: true },
          localRawStatus: {
            adapters: [
              ...fullAdapters,
              // Wire adapter omitting `transcript` (discovered via `not_available` on first open)
              {
                host: "wire-no-tx",
                accounts: "single",
                instances: "per_batch",
                permission_modes: [],
              },
            ],
          },
        };

        const drawer = createSeatDrawerController({
          page: page as never,
          el: dom.el as never,
          ask: (async () => ({ ok: true as const, result: [] })) as never,
          sendWs: (f) => {
            frames.push(f);
            return true;
          },
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          draw: () => {},
        });

        // Case A: `transcript: false` in adapter declaration -> immediate single-column layout + Mode: read-only
        drawer.openSeatDrawer("oc-declared");
        assert.equal(dom.el("seat-drawer").classList.contains("is-no-transcript"), true);
        assert.equal(dom.el("drawer-tabs").hidden, true);
        assert.equal(dom.el("drawer-transcript-pane").hidden, true);
        assert.equal(
          frames.filter((f) => f["follow"] === "seat.transcript.follow").length,
          0,
          "never opens seat.transcript.follow when adapter declares transcript: false",
        );
        const modeText = dom
          .findAll(dom.el("drawer-health-sec"), () => true)
          .map((n) => n.textContent)
          .join("");
        assert.equal(modeText, "Mode: read-only");
        const noTxNote = dom.findAll(
          dom.el("drawer-overview-pane"),
          (n) => n.id === "drawer-no-tx-note",
        )[0];
        assert.ok(noTxNote !== undefined && !noTxNote.hidden);
        assert.ok(
          dom
            .findAll(noTxNote, () => true)
            .map((n) => n.textContent)
            .join("")
            .includes(NO_TRANSCRIPT_HOST_NOTE),
        );

        // Case B: Switching to Codex (`transcript: true`) restores 2-column split, tabs, and Sandbox: read-only
        drawer.openSeatDrawer("cx-seat");
        assert.equal(dom.el("seat-drawer").classList.contains("is-no-transcript"), false);
        assert.equal(dom.el("drawer-tabs").hidden, false);
        assert.equal(noTxNote.hidden, true);
        const cxModeText = dom
          .findAll(dom.el("drawer-health-sec"), () => true)
          .map((n) => n.textContent)
          .join("");
        assert.equal(cxModeText, "Sandbox: read-only");

        // Case C: Wire adapter omitting `transcript` whose `seat.transcript.follow` ends with `not_available`
        // (`reason: "not_declared"`) collapses cleanly too!
        drawer.openSeatDrawer("acp-wire");
        drawer.transcriptEnded({
          error: {
            code: "not_available",
            reason: "not_declared",
            message: "the wire-no-tx adapter does not read its sessions' records",
          },
        });
        assert.equal(dom.el("seat-drawer").classList.contains("is-no-transcript"), true);
        assert.equal(dom.el("drawer-tabs").hidden, true);
        assert.equal(dom.el("drawer-transcript-pane").hidden, true);
        assert.equal(noTxNote.hidden, false);
        drawer.closeDrawer();
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        dom.restore();
      }
    });
  });

  describe("seats open to others and command-asking posture (decision 0065, #1171)", () => {
    const PEERS = [
      { user: "lan:ann", name: "Ann", deliver: "passive" },
      { user: "lan:bob", name: "Bob", deliver: "turn" },
    ];

    it("distinguishes never, host_decides, reported, and null (not known) without ever calling a mode safe, ignores unopened/remote/legacy seats, pops open-unasked seats out of pools, and keeps notice.list text untouched", async () => {
      const { normalizeHubNotice } = await import("../src/ui/page/hub-notices.js");

      // 1. `asks: "never"` + non-empty `opened_to` -> marked `opensUnasked`
      const neverObj = {
        seat: "dev",
        instance: "1.1",
        state: "idle",
        host: "claude-code",
        asks: "never",
        mode: "bypassPermissions",
        opened_to: PEERS,
      };
      assert.equal(isSeatOpenUnasked(neverObj), true);
      const neverExp = describeSeatOpenExposure(neverObj);
      assert.ok(neverExp !== null);
      assert.equal(neverExp.asks, "never");
      assert.equal(neverExp.opensUnasked, true);
      assert.equal(neverExp.badge, "No ask");
      assert.equal(neverExp.namesText, "Ann, Bob");
      assert.match(neverExp.fullText, /Open to Ann \(passive\), Bob \(turn\)/);
      assert.match(neverExp.fullText, /bypassPermissions/);
      assert.match(neverExp.fullText, /Commands run without asking you/);
      const row = seatRow(neverObj);
      assert.deepEqual(
        row.cells.find(([k]) => k === "exposure"),
        ["exposure", "open to others, and runs commands without asking"],
      );
      assert.equal(resolveSeatSandbox(neverObj)?.mode, "bypassPermissions");

      // 2. `asks: "host_decides"` -> not marked `opensUnasked`, explains host decides, never "safe"
      const hostDecidesExp = describeSeatOpenExposure({
        ...neverObj,
        asks: "host_decides",
        mode: "auto",
      });
      assert.ok(hostDecidesExp !== null);
      assert.equal(hostDecidesExp.asks, "host_decides");
      assert.equal(hostDecidesExp.opensUnasked, false);
      assert.equal(hostDecidesExp.badge, null);
      assert.match(hostDecidesExp.fullText, /host decides whether to ask/i);
      assert.doesNotMatch(hostDecidesExp.fullText, /\bsafe\b/i);

      // 3. `asks: "reported"` -> states reported mode, never says "safe", "limited", or "always asks"
      const reportedExp = describeSeatOpenExposure({
        ...neverObj,
        asks: "reported",
        mode: "default",
      });
      assert.ok(reportedExp !== null);
      assert.equal(reportedExp.asks, "reported");
      assert.equal(reportedExp.opensUnasked, false);
      assert.match(reportedExp.fullText, /Host reports mode "default"/);
      assert.doesNotMatch(reportedExp.fullText, /\b(safe|limited|always asks)\b/i);

      // 4. `asks: null` (or unrecognized enum) -> "unknown" ("not known"), NEVER "safe" or "asks"
      for (const unknownAsks of [null, undefined, "future_enum"]) {
        const unkExp = describeSeatOpenExposure({
          ...neverObj,
          asks: unknownAsks,
          mode: null,
        });
        assert.ok(unkExp !== null);
        assert.equal(unkExp.asks, "unknown");
        assert.equal(unkExp.opensUnasked, false);
        assert.match(unkExp.heading, /not known/i);
        assert.match(
          unkExp.fullText,
          /Whether this session asks before running commands is not known/,
        );
        assert.doesNotMatch(unkExp.fullText, /\b(safe|limited|always asks)\b/i);
      }

      // 5. `opened_to: []`, `opened_to: null`, older daemon omitting fields, or off-computer seats -> null
      assert.equal(describeSeatOpenExposure({ ...neverObj, opened_to: [] }), null);
      assert.equal(describeSeatOpenExposure({ ...neverObj, opened_to: null }), null);
      assert.equal(
        describeSeatOpenExposure({ seat: "legacy", instance: "1.1", state: "idle" }),
        null,
      );
      assert.equal(
        describeSeatOpenExposure({ ...neverObj, remote_reason: null, device_name: null }),
        null,
      );
      assert.equal(
        describeSeatOpenExposure(
          { ...neverObj, device_name: "other-mac" },
          { localDevice: "this-mac" },
        ),
        null,
      );

      // 6. Wildcard pool folding pops out an open-and-unasked seat so it never hides in a collapsed hive
      const poolSeats = [
        ...[1, 2, 3, 4, 5].map((i) => ({
          seat: `worker-${i}`,
          instance: `1.${i}`,
          state: "idle",
          user: "lan:joseph",
          ...(i === 2 ? { asks: "never", mode: "danger-full-access", opened_to: PEERS } : {}),
        })),
        {
          seat: "ann-desk",
          instance: "9.1",
          state: "idle",
          user: "lan:ann",
          remote_reason: "user",
        },
      ];
      const lay = territoryLayout({
        objects: poolSeats,
        rules: { version: 3 },
        localDevice: "this-mac",
        me: "lan:joseph",
        width: 1100,
      });
      assert.equal(
        lay.nodes.some((n) => n.name === "worker-2"),
        true,
        "open-unasked wildcard seat must pop out of collapsed pool",
      );
      assert.equal(lay.pools[0]?.seats.length, 4);

      // 7. `seat_stopped_asking` notice from `notice.list` keeps its exact local-process security wording
      const settledSentence =
        "dev now runs commands without asking, and it is open to Ann, Bob: it may do at once what they write. Put it back to a mode that asks you. Or close it to them: batolin rules explain dev --line ops shows which rule opens it, and the rules file is where to change it";
      const normalized = normalizeHubNotice({
        id: "local:seat_stopped_asking:1",
        action: "seat_stopped_asking",
        at: 1_798_500_000,
        text: settledSentence,
        of_own_account: false,
        not_you: null,
      });
      assert.equal(normalized?.text, settledSentence);
      assert.equal(normalized?.ofOwnAccount, false);
      assert.equal(normalized?.notYou, null);
    });

    it("renders board marks (bottom pill + top pip fallback) and Seat Drawer disclosures across all 0065 states", async () => {
      const dom = installFakeDom([
        "territory-viewport",
        "territory-graph",
        "canvas-minimap",
        "canvas-tooltip",
        "canvas-meta",
        "account-rail",
        "line-badges",
        "ctrl-clear-focus",
        "ctrl-reset-pos",
        "seat-drawer",
        "drawer-tabs",
        "drawer-tab-overview",
        "drawer-tab-transcript",
        "drawer-overview-pane",
        "drawer-transcript-pane",
        "drawer-seat-avatar",
        "drawer-seat-name",
        "drawer-seat-state",
        "drawer-seat-sub",
        "drawer-host-ic",
        "drawer-describe-sec",
        "drawer-question-sec",
        "drawer-health-sec",
        "drawer-bg-sec",
        "drawer-bg-summary",
        "drawer-bg-list",
        "drawer-stats-sec",
        "drawer-queue",
        "drawer-queue-cnt",
        "drawer-queue-drop-note",
        "drawer-enter-btn",
        "drawer-start-btn",
        "drawer-stop-btn",
        "drawer-clear-btn",
        "drawer-rm-btn",
        "drawer-cmd-box",
        "drawer-cmd-shell",
        "drawer-copy-btn",
        "drawer-compose-form",
        "drawer-compose-input",
        "drawer-compose-send",
        "drawer-compose-attach",
        "drawer-compose-warn",
        "drawer-compose-perm-note",
        "drawer-compose-now-note",
        "drawer-compose-status",
        "drawer-tx-list",
        "drawer-tx-status",
        "drawer-tx-notice",
        "drawer-tx-broken",
        "drawer-tx-jump-rail",
      ]);
      try {
        const objects = new Map<string, Record<string, unknown>>([
          [
            "open-never",
            {
              seat: "open-never",
              user: "lan:joseph",
              host: "claude-code",
              state: "idle",
              instance: "1.1",
              asks: "never",
              mode: "bypassPermissions",
              opened_to: PEERS,
            },
          ],
          [
            "open-never-blocked",
            {
              seat: "open-never-blocked",
              user: "lan:joseph",
              host: "codex",
              state: "idle",
              instance: "1.2",
              reply_blocked: "collaborators",
              asks: "never",
              mode: "danger-full-access",
              opened_to: PEERS,
            },
          ],
          [
            "open-unknown",
            {
              seat: "open-unknown",
              user: "lan:joseph",
              host: "claude-code",
              state: "idle",
              instance: "1.3",
              asks: null,
              mode: "default",
              opened_to: PEERS,
            },
          ],
          [
            "open-host-decides",
            {
              seat: "open-host-decides",
              user: "lan:joseph",
              host: "claude-code",
              state: "idle",
              instance: "1.4",
              asks: "host_decides",
              mode: "auto",
              opened_to: PEERS,
            },
          ],
          [
            "open-reported",
            {
              seat: "open-reported",
              user: "lan:joseph",
              host: "codex",
              state: "idle",
              instance: "1.5",
              asks: "reported",
              mode: "read-only",
              opened_to: PEERS,
            },
          ],
          [
            "closed-never",
            {
              seat: "closed-never",
              user: "lan:joseph",
              host: "claude-code",
              state: "idle",
              instance: "1.6",
              asks: "never",
              mode: "bypassPermissions",
              opened_to: [],
            },
          ],
        ]);

        renderTerritoryCanvas({
          doc: dom.doc as never,
          viewportEl: dom.el("territory-viewport") as never,
          graphHost: dom.el("territory-graph") as never,
          minimapEl: dom.el("canvas-minimap") as never,
          tooltipEl: dom.el("canvas-tooltip") as never,
          metaEl: dom.el("canvas-meta") as never,
          accountRailEl: dom.el("account-rail") as never,
          lineBadgesEl: dom.el("line-badges") as never,
          clearFocusBtn: dom.el("ctrl-clear-focus") as never,
          resetPosBtn: dom.el("ctrl-reset-pos") as never,
          objects,
          line: "team-line",
          rules: { version: 3 },
          messages: new Map() as never,
          threads: new Map(),
          seenPairs: new Set(),
          localDevice: "this-mac",
          me: "lan:joseph",
          lens: "flow",
          permActor: "__person__",
          permDryVerdict: null,
          showRules: true,
          activeOnly: false,
          selectedSeat: null,
          selectedNodes: new Set(),
          highlightedThread: null,
          highlightAccount: null,
          expandedPools: new Set(),
          collabVisibility: new Map(),
          nodeOffsets: new Map(),
          renderRev: "r-0065",
          getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
          onPanToSvg: () => {},
          onInteractionChange: () => {},
          onOffsetsChanged: () => {},
          onSelectSeat: () => {},
          onClickOperator: () => {},
          onSelectPermActor: () => {},
          onInspectAirlock: () => {},
          onToggleNodeSelect: () => {},
          onPortConnect: () => {},
          onTogglePool: () => {},
          onToggleCollabVis: () => {},
          onHoverAccount: () => {},
          onClickAccount: () => {},
        });

        const host = dom.el("territory-graph");
        // Only `open-never` (bottom pill) and `open-never-blocked` (top `!` pip alongside reply pill) get board marks
        const markedPills = dom.findAll(
          host,
          (n) => typeof n.attrs["data-unasked-pill"] === "string",
        );
        assert.deepEqual(markedPills.map((n) => n.attrs["data-unasked-pill"]).sort(), [
          "open-never",
          "open-never-blocked",
        ]);
        assert.equal(
          markedPills.find((n) => n.attrs["data-unasked-pill"] === "open-never")?.attrs["class"],
          "t-unasked-pill",
        );
        assert.equal(
          markedPills.find((n) => n.attrs["data-unasked-pill"] === "open-never-blocked")?.attrs[
            "class"
          ],
          "t-unasked-pip",
        );

        // Seat Drawer disclosures across all 4 `asks` states + unopened seat
        const page: Record<string, unknown> = {
          line: "team-line",
          me: "lan:joseph",
          localDevice: "this-mac",
          status: { objects },
          allLines: new Map([["team-line", { objects }]]),
          localRawStatus: { adapters: [] },
          capabilities: { supportsApiV1: true },
          sendingSupported: true,
          sendingUnavailableReason: null,
          sessionListSupported: true,
          cannotAnswerByLine: new Map(),
          replyBlockedCauses: new Map(),
          rejectedMessages: new Map(),
          handedMessages: new Map(),
          turnEndedMessages: new Map(),
          seatDeviceNames: new Map(),
          queueSeat: null,
          queueLine: null,
          drawerTab: "overview",
          transcriptId: null,
          transcriptEntries: [],
          transcriptSynced: false,
          transcriptError: null,
          transcriptBroken: null,
          queueTickets: { begin: () => 1, current: () => true },
        };
        const drawer = createSeatDrawerController({
          page: page as never,
          el: (id: string) => dom.el(id) as never,
          ask: (async (op: string) =>
            op === "queue.list"
              ? { ok: true as const, result: [] }
              : { ok: true as const, result: {} }) as never,
          sendWs: () => true,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          draw: () => {},
        });

        const readHealth = () =>
          dom
            .findAll(dom.el("drawer-health-sec"), () => true)
            .map((n) => n.textContent)
            .join(" ");

        drawer.openSeatDrawer("open-never");
        assert.equal(
          dom.findAll(dom.el("drawer-health-sec"), (n) => n.attrs["data-seat-asks"] === "never")
            .length,
          1,
        );
        assert.match(readHealth(), /runs commands without asking/);
        assert.match(readHealth(), /Ann \(passive\), Bob \(turn\)/);

        drawer.openSeatDrawer("open-unknown");
        const unkBoxes = dom.findAll(
          dom.el("drawer-health-sec"),
          (n) => n.attrs["data-seat-asks"] === "unknown",
        );
        assert.equal(unkBoxes.length, 1);
        assert.match(readHealth(), /command asking not known/i);
        assert.doesNotMatch(readHealth(), /\bsafe\b/i);
        assert.equal(
          dom.findAll(dom.el("drawer-health-sec"), (n) => n.className.includes("is-healthy"))
            .length,
          0,
          "open seat with unknown asks must never show a green is-healthy mode pill",
        );

        drawer.openSeatDrawer("open-host-decides");
        assert.equal(
          dom.findAll(
            dom.el("drawer-health-sec"),
            (n) => n.attrs["data-seat-asks"] === "host_decides",
          ).length,
          1,
        );
        assert.match(readHealth(), /host decides whether to ask/i);

        drawer.openSeatDrawer("open-reported");
        assert.equal(
          dom.findAll(dom.el("drawer-health-sec"), (n) => n.attrs["data-seat-asks"] === "reported")
            .length,
          1,
        );
        assert.match(readHealth(), /Host reports mode "read-only"/);
        assert.doesNotMatch(readHealth(), /\bsafe\b/i);
        assert.equal(
          dom.findAll(dom.el("drawer-health-sec"), (n) => n.className.includes("is-healthy"))
            .length,
          0,
          "open seat with reported mode must use neutral styling rather than green is-healthy",
        );

        drawer.openSeatDrawer("closed-never");
        assert.equal(
          dom.findAll(
            dom.el("drawer-health-sec"),
            (n) => typeof n.attrs["data-seat-asks"] === "string",
          ).length,
          0,
          "seat with empty opened_to shows no cross-user exposure banner",
        );
        drawer.closeDrawer();
        await new Promise<void>((r) => setImmediate(r));
      } finally {
        dom.restore();
      }
    });
  });

  describe("read-only blueprint permission view evaluation", () => {
    it("evaluates §4.15 seats[].publish deny/allow, array open[].match, mesh default allow, and treats unknown off-computer seats as cross-user (§4.13)", async () => {
      const { evaluatePermissions, resolveSeatUser } = await import("../src/ui/page/threads.js");

      // 1. §4.15 seats[].publish.deny overrides default mesh allow for local seats
      const localStates = new Map<string, Record<string, unknown>>([
        ["dev-ui", { seat: "dev-ui", instance: "1", state: "idle" }],
        ["pm", { seat: "pm", instance: "2", state: "idle" }],
        ["qa", { seat: "qa", instance: "3", state: "idle" }],
      ]);
      const denyRules = {
        version: 4,
        seats: [{ match: ["dev-ui"], publish: { deny: ["seat.pm"] } }],
      };
      const mat = evaluatePermissions(denyRules, localStates, "alice", "dev-ui", {
        localDevice: "mac-studio",
      });
      assert.equal(mat.outgoing.get("pm")?.effect, "deny");
      assert.equal(mat.outgoing.get("qa")?.effect, "allow");

      // 2. §4.13: a seat whose `user` is absent or null and is NOT on this computer is somebody else's
      const mixedStates = new Map<string, Record<string, unknown>>([
        ["dev-ui", { seat: "dev-ui", instance: "1", state: "idle" }],
        [
          "unknown-remote",
          {
            seat: "unknown-remote",
            instance: "2",
            state: "idle",
            user: null,
            device_name: null,
            remote_reason: null,
          },
        ],
        [
          "other-box-unknown",
          { seat: "other-box-unknown", instance: "3", state: "idle", device_name: "other-mac" },
        ],
        [
          "sam-desk",
          {
            seat: "sam-desk",
            instance: "4",
            state: "idle",
            user: "lan:sam",
            device_name: null,
            remote_reason: null,
          },
        ],
      ]);
      assert.notEqual(
        resolveSeatUser(mixedStates.get("unknown-remote"), "alice", "mac-studio"),
        "alice",
      );
      assert.notEqual(
        resolveSeatUser(mixedStates.get("other-box-unknown"), "alice", "mac-studio"),
        "alice",
      );
      assert.equal(resolveSeatUser(mixedStates.get("dev-ui"), "alice", "mac-studio"), "alice");

      const openRules = {
        version: 4,
        open: [
          {
            from: { match: ["dev-ui"] },
            to: { user: "lan:sam", match: [{ prefix: "sam-" }] },
            deliver: "passive",
          },
        ],
      };
      const mixedMat = evaluatePermissions(openRules, mixedStates, "alice", "dev-ui", {
        localDevice: "mac-studio",
      });
      assert.equal(mixedMat.outgoing.get("unknown-remote")?.boundary, "cross_user");
      assert.equal(mixedMat.outgoing.get("unknown-remote")?.effect, "isolated");
      assert.equal(mixedMat.outgoing.get("other-box-unknown")?.boundary, "cross_user");
      assert.equal(mixedMat.outgoing.get("other-box-unknown")?.effect, "isolated");
      assert.equal(mixedMat.outgoing.get("sam-desk")?.boundary, "cross_user");
      assert.equal(mixedMat.outgoing.get("sam-desk")?.effect, "allow");
      assert.equal(mixedMat.outgoing.get("sam-desk")?.maxDeliver, "passive");

      // 3. Index HTML includes the CSP-safe inline SVG ocean-tide blueprint layer
      const html = Buffer.from(uiAssets().get("")?.body ?? "").toString("utf8");
      assert.ok(html.includes('id="blueprint-tide"'));
      assert.ok(html.includes('id="bt-edge-rough"'));

      // 4. Read-only rule-change guidance includes `batolin rules push <line>` for shared lines
      //    and keeps `batolin rules check` argument-free
      const { formatRuleChangeGuidance } = await import("../src/ui/page/app.js");
      assert.equal(
        formatRuleChangeGuidance("solo-desk", "unknown", false),
        "Rules are read-only here. Edit the rules file for solo-desk, then run: batolin rules check.",
      );
      assert.equal(
        formatRuleChangeGuidance("team-line", "owner", true),
        "Rules are read-only here. Edit the rules file for team-line, then run: batolin rules check (and batolin rules push team-line to share it).",
      );
      assert.equal(
        formatRuleChangeGuidance("team-line", "collaborator", true),
        "Only the line owner can change rules on team-line.",
      );
    });

    it("reports partial group and pool permissions instead of plain Allowed when seats differ", () => {
      const states = new Map<string, Record<string, unknown>>([
        ["worker-1", { seat: "worker-1", instance: "1", state: "idle", device_name: "mac-studio" }],
        ["worker-2", { seat: "worker-2", instance: "2", state: "idle", device_name: "mac-studio" }],
        ["worker-3", { seat: "worker-3", instance: "3", state: "idle", device_name: "mac-studio" }],
        ["worker-4", { seat: "worker-4", instance: "4", state: "idle", device_name: "mac-studio" }],
        ["worker-5", { seat: "worker-5", instance: "5", state: "idle", device_name: "mac-studio" }],
        [
          "mixed-target",
          { seat: "mixed-target", instance: "6", state: "idle", device_name: "mac-studio" },
        ],
        [
          "open-target",
          { seat: "open-target", instance: "7", state: "idle", device_name: "mac-studio" },
        ],
        [
          "denied-target",
          { seat: "denied-target", instance: "8", state: "idle", device_name: "mac-studio" },
        ],
        [
          "sam-desk",
          {
            seat: "sam-desk",
            instance: "9",
            state: "idle",
            user: "lan:sam",
            device_name: null,
            remote_reason: null,
          },
        ],
        [
          "sam-private",
          {
            seat: "sam-private",
            instance: "10",
            state: "idle",
            user: "lan:sam",
            device_name: null,
            remote_reason: null,
          },
        ],
      ]);
      const workers = ["worker-1", "worker-2", "worker-3", "worker-4", "worker-5"];
      const rules = {
        version: 4,
        seats: [
          {
            match: ["worker-3", "worker-4", "worker-5"],
            publish: { deny: ["seat.mixed-target"] },
          },
          {
            match: [{ prefix: "worker-" }],
            publish: { deny: ["seat.denied-target"] },
          },
        ],
        open: [
          {
            from: { match: ["worker-1", "worker-2"] },
            to: { user: "lan:sam", match: ["sam-desk"] },
            deliver: "turn",
          },
        ],
      };

      // 1. Direct helper: mixed allow + deny (2 of 5) -> partial, never plain "Allowed"
      const mixed = summarizeGroupPermission(rules, states, "alice", workers, "mixed-target", {
        localDevice: "mac-studio",
      });
      assert.equal(mixed?.effect, "partial");
      assert.equal(mixed?.allowedCount, 2);
      assert.equal(mixed?.deniedCount, 3);
      assert.equal(mixed?.total, 5);
      assert.equal(mixed?.summary, "2 of 5 seats may");
      assert.ok(!mixed?.summary.includes("Allowed"));

      // 2. Direct helper: mixed cross-user allow + isolated (2 of 5) -> partial
      const mixedCross = summarizeGroupPermission(rules, states, "alice", workers, "sam-desk", {
        localDevice: "mac-studio",
      });
      assert.equal(mixedCross?.effect, "partial");
      assert.equal(mixedCross?.allowedCount, 2);
      assert.equal(mixedCross?.isolatedCount, 3);
      assert.equal(mixedCross?.total, 5);
      assert.equal(mixedCross?.summary, "2 of 5 seats may");

      // 3. Direct helper: all allowed (5 of 5) -> allow
      const allOpen = summarizeGroupPermission(rules, states, "alice", workers, "open-target", {
        localDevice: "mac-studio",
      });
      assert.equal(allOpen?.effect, "allow");
      assert.equal(allOpen?.allowedCount, 5);
      assert.equal(allOpen?.total, 5);
      assert.equal(allOpen?.summary, "Allowed (turn)");

      // 4. Direct helper: none allowed (all denied / all isolated)
      const allDenied = summarizeGroupPermission(rules, states, "alice", workers, "denied-target", {
        localDevice: "mac-studio",
      });
      assert.equal(allDenied?.effect, "deny");
      assert.equal(allDenied?.allowedCount, 0);
      assert.equal(allDenied?.total, 5);

      const allIsolated = summarizeGroupPermission(rules, states, "alice", workers, "sam-private", {
        localDevice: "mac-studio",
      });
      assert.equal(allIsolated?.effect, "isolated");
      assert.equal(allIsolated?.allowedCount, 0);
      assert.equal(allIsolated?.total, 5);

      // 5. Direct helper: excludes target seat itself and deduplicates members
      const deduped = summarizeGroupPermission(
        rules,
        states,
        "alice",
        ["worker-1", "worker-1", "worker-3", "mixed-target"],
        "mixed-target",
        { localDevice: "mac-studio" },
      );
      assert.equal(deduped?.effect, "partial");
      assert.equal(deduped?.allowedCount, 1);
      assert.equal(deduped?.total, 2);
      assert.equal(deduped?.summary, "1 of 2 seats may");

      // 6. Rendered Blueprint SVG with selected 5-seat pool shows partial state on edge, pill,
      //    corner badge, and node (plus hover tooltips), never plain "Allowed"
      const dom = installFakeDom([
        "territory-viewport",
        "territory-graph",
        "canvas-minimap",
        "canvas-tooltip",
        "canvas-meta",
        "account-rail",
        "line-badges",
        "ctrl-clear-focus",
        "ctrl-reset-pos",
      ]);
      try {
        const baseCtx = {
          doc: (globalThis as Record<string, unknown>)["document"] as never,
          viewportEl: dom.el("territory-viewport") as never,
          graphHost: dom.el("territory-graph") as never,
          minimapEl: dom.el("canvas-minimap") as never,
          tooltipEl: dom.el("canvas-tooltip") as never,
          metaEl: dom.el("canvas-meta") as never,
          accountRailEl: dom.el("account-rail") as never,
          lineBadgesEl: dom.el("line-badges") as never,
          clearFocusBtn: dom.el("ctrl-clear-focus") as never,
          resetPosBtn: dom.el("ctrl-reset-pos") as never,
          objects: states,
          line: "team",
          rules,
          messages: new Map<string, never>(),
          threads: new Map<string, never>(),
          seenPairs: new Set<string>(),
          localDevice: "mac-studio",
          me: "alice",
          localAccounts: [],
          lens: "perm" as const,
          permDryTarget: "",
          permDryVerdict: null,
          showRules: true,
          activeOnly: false,
          selectedSeat: null,
          selectedNodes: new Set<string>(),
          highlightedThread: null,
          highlightAccount: null,
          expandedPools: new Set<string>(),
          collabVisibility: new Map<string, "blackbox" | "transparent">(),
          nodeOffsets: new Map<string, { dx: number; dy: number }>(),
          primarySeats: new Set<string>(),
          wildcardDevices: new Set<string>(),
          getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
          onPanToSvg: () => {},
          onInteractionChange: () => {},
          onOffsetsChanged: () => {},
          onSelectSeat: () => {},
          onCustomizeAvatar: () => {},
          onClickOperator: () => {},
          onSelectPermActor: () => {},
          onInspectRuleAction: () => {},
          onInspectAirlock: () => {},
          onToggleNodeSelect: () => {},
          onPortConnect: () => {},
          onTogglePool: () => {},
          onCollapseAllPools: () => {},
          onToggleCollabVis: () => {},
          onHoverAccount: () => {},
          onClickAccount: () => {},
        };

        const initialLay = renderTerritoryCanvas({
          ...baseCtx,
          permActor: "open-target",
          permActorMembers: [],
        });
        const workerPool = initialLay.pools.find((p) => p.prefix === "worker-*");
        assert.ok(workerPool !== undefined, "5 worker-* seats form a pool");

        renderTerritoryCanvas({
          ...baseCtx,
          permActor: `pool:${workerPool.key}`,
          permActorMembers: workers,
        });

        const host = dom.el("territory-graph");
        const tooltip = dom.el("canvas-tooltip");
        const subtreeText = (root: ReturnType<typeof dom.findAll>[number] | undefined) =>
          root === undefined
            ? ""
            : dom
                .findAll(root, () => true)
                .map((n) => n.textContent)
                .join(" ");

        // Mixed target (2 of 5 allowed): edge, pill, corner badge, node all show partial state
        const mixedEdge = dom.findAll(
          host,
          (n) => n.getAttribute("data-perm-to") === "mixed-target",
        )[0];
        assert.equal(mixedEdge?.getAttribute("data-perm-effect"), "partial");
        assert.ok(mixedEdge?.getAttribute("class")?.includes("is-partial"));

        const mixedPill = dom.findAll(
          host,
          (n) => n.getAttribute("data-rule-toggle-to") === "mixed-target",
        )[0];
        assert.equal(mixedPill?.getAttribute("data-perm-effect"), "partial");
        assert.ok(mixedPill?.getAttribute("class")?.includes("is-partial"));
        assert.ok(subtreeText(mixedPill).includes("2/5"));
        assert.ok(mixedPill?.getAttribute("aria-label")?.includes("2 of 5 seats may"));
        assert.ok(!mixedPill?.getAttribute("aria-label")?.includes("Allowed"));

        const mixedCorner = dom.findAll(
          host,
          (n) => n.getAttribute("data-seat-rule-hint") === "mixed-target",
        )[0];
        assert.equal(mixedCorner?.getAttribute("data-perm-effect"), "partial");
        assert.ok(mixedCorner?.getAttribute("class")?.includes("is-partial"));
        assert.ok(subtreeText(mixedCorner).includes("2/5"));
        assert.ok(mixedCorner?.getAttribute("aria-label")?.includes("2 of 5 seats may"));
        assert.ok(!mixedCorner?.getAttribute("aria-label")?.includes("Allowed"));

        mixedPill?.listeners["mouseenter"]?.[0]?.({
          clientX: 90,
          clientY: 90,
          stopPropagation: () => {},
        } as never);
        assert.ok(subtreeText(tooltip).includes("2 of 5 seats may"));
        assert.ok(!subtreeText(tooltip).includes("Allowed"));

        mixedCorner?.listeners["mouseenter"]?.[0]?.({
          clientX: 100,
          clientY: 100,
          stopPropagation: () => {},
        } as never);
        assert.ok(subtreeText(tooltip).includes("2 of 5 seats may"));
        assert.ok(!subtreeText(tooltip).includes("Allowed"));

        const mixedNode = dom.findAll(
          host,
          (n) =>
            n.getAttribute("data-seat") === "mixed-target" &&
            (n.getAttribute("class") ?? "").includes("t-node"),
        )[0];
        assert.ok(mixedNode?.getAttribute("class")?.includes("perm-partial"));
        assert.ok(!mixedNode?.getAttribute("class")?.includes("perm-allow"));
        mixedNode?.listeners["mouseenter"]?.[0]?.({
          clientX: 120,
          clientY: 120,
          stopPropagation: () => {},
        } as never);
        assert.ok(subtreeText(tooltip).includes("2 of 5 seats may"));
        assert.ok(!subtreeText(tooltip).includes("Allowed"));

        // Unanimous allow target (5 of 5): shows Allowed
        const openCorner = dom.findAll(
          host,
          (n) => n.getAttribute("data-seat-rule-hint") === "open-target",
        )[0];
        assert.equal(openCorner?.getAttribute("data-perm-effect"), "allow");
        assert.ok(openCorner?.getAttribute("class")?.includes("is-allowed"));
        assert.ok(openCorner?.getAttribute("aria-label")?.includes("Allowed (turn)"));

        // Unanimous deny target (0 of 5): shows Blocked / deny
        const deniedCorner = dom.findAll(
          host,
          (n) => n.getAttribute("data-seat-rule-hint") === "denied-target",
        )[0];
        assert.equal(deniedCorner?.getAttribute("data-perm-effect"), "deny");
        assert.ok(deniedCorner?.getAttribute("class")?.includes("is-blocked"));
        assert.ok(deniedCorner?.getAttribute("aria-label")?.includes("Blocked"));

        // 7. Device group enclosure selection: 2 of 8 local seats may write to @sam-desk
        const macEncl = initialLay.enclosures.find((e) => e.name === "mac-studio");
        assert.ok(macEncl !== undefined, "local mac-studio device enclosure exists");
        const macMembers = [
          ...macEncl.seats.map((s) => s.name),
          ...macEncl.pools.flatMap((pl) => pl.seats.map((s) => String(s["seat"]))),
        ];
        assert.equal(macMembers.length, 8);
        renderTerritoryCanvas({
          ...baseCtx,
          permActor: macEncl.key,
          permActorMembers: macMembers,
        });
        const samEdge = dom.findAll(host, (n) => n.getAttribute("data-perm-to") === "sam-desk")[0];
        assert.equal(samEdge?.getAttribute("data-perm-effect"), "partial");
        const samPill = dom.findAll(
          host,
          (n) => n.getAttribute("data-rule-toggle-to") === "sam-desk",
        )[0];
        assert.equal(samPill?.getAttribute("data-perm-effect"), "partial");
        assert.ok(subtreeText(samPill).includes("2/8"));
        assert.ok(samPill?.getAttribute("aria-label")?.includes("2 of 8 seats may"));
        assert.ok(!samPill?.getAttribute("aria-label")?.includes("Allowed"));
      } finally {
        dom.restore();
      }
    });
  });

  describe("cross-user open gates and permission lens DOM (#1101)", () => {
    it("draws zero airlocks without open, preserves owner+peer gates on collaborator view, and enforces unidirectional permission lens", () => {
      const dom = installFakeDom([
        "territory-viewport",
        "territory-graph",
        "canvas-minimap",
        "canvas-tooltip",
        "canvas-meta",
        "account-rail",
        "line-badges",
        "attention-swimlane",
        "canvas-stage",
        "ctrl-clear-focus",
        "ctrl-reset-pos",
        "perm-inspector",
      ]);
      try {
        const rulesClosed = { version: 3 };
        const rulesOpen = {
          version: 3,
          grants: [
            { user: "lan:alice", seats: ["alice-desk", "alice-secret"] },
            { user: "lan:bob", seats: ["bob-qa"] },
          ],
          open: [
            {
              from: { match: ["dev"] },
              to: { user: "lan:alice", match: ["alice-desk"] },
              deliver: "turn",
            },
            {
              from: { user: "lan:alice", match: [{ prefix: "alice-" }] },
              to: { match: ["dev"] },
            },
            {
              from: { user: "lan:bob", match: ["bob-qa"] },
              to: { user: "lan:alice", match: ["alice-desk"] },
            },
          ],
        };
        const aliceCollabView = {
          version: 3,
          grants: [{ user: "lan:alice", seats: ["alice-desk", "alice-secret"] }],
          open: rulesOpen.open,
        };

        const josephSeats = new Map<string, Record<string, unknown>>([
          [
            "dev",
            {
              seat: "dev",
              user: "lan:joseph",
              device_name: "joseph-mac",
              state: "idle",
              instance: "i1",
            },
          ],
          [
            "hiddenowner",
            {
              seat: "hiddenowner",
              user: "lan:joseph",
              device_name: "joseph-mac",
              state: "idle",
              instance: "i2",
            },
          ],
          [
            "alice-desk",
            {
              seat: "alice-desk",
              user: "lan:alice",
              device_name: null,
              state: "idle",
              instance: "i3",
            },
          ],
          [
            "alice-secret",
            {
              seat: "alice-secret",
              user: "lan:alice",
              device_name: null,
              state: "idle",
              instance: "i4",
            },
          ],
          [
            "bob-qa",
            {
              seat: "bob-qa",
              user: "lan:bob",
              device_name: null,
              state: "idle",
              instance: "i5",
            },
          ],
        ]);

        const renderCanvas = (
          rules: Record<string, unknown>,
          objects: Map<string, Record<string, unknown>>,
          me: string,
          lineRole: "owner" | "collaborator",
          rev: string,
        ) => {
          renderTerritoryCanvas({
            doc: dom.doc as never,
            viewportEl: dom.el("territory-viewport") as never,
            graphHost: dom.el("territory-graph") as never,
            minimapEl: dom.el("canvas-minimap") as never,
            tooltipEl: dom.el("canvas-tooltip") as never,
            metaEl: dom.el("canvas-meta") as never,
            accountRailEl: dom.el("account-rail") as never,
            lineBadgesEl: dom.el("line-badges") as never,
            clearFocusBtn: dom.el("ctrl-clear-focus") as never,
            resetPosBtn: dom.el("ctrl-reset-pos") as never,
            objects,
            line: "shared-line",
            lineRole,
            rules,
            messages: new Map() as never,
            threads: new Map(),
            seenPairs: new Set(),
            localDevice: me === "lan:alice" ? "alice-mac" : "joseph-mac",
            me,
            lens: "flow",
            permActor: "__person__",
            permDryVerdict: null,
            showRules: true,
            activeOnly: false,
            selectedSeat: null,
            selectedNodes: new Set(),
            highlightedThread: null,
            highlightAccount: null,
            expandedPools: new Set(),
            collabVisibility: new Map(),
            nodeOffsets: new Map(),
            renderRev: rev,
            getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
            onPanToSvg: () => {},
            onInteractionChange: () => {},
            onOffsetsChanged: () => {},
            onSelectSeat: () => {},
            onClickOperator: () => {},
            onSelectPermActor: () => {},
            onInspectAirlock: () => {},
            onToggleNodeSelect: () => {},
            onPortConnect: () => {},
            onTogglePool: () => {},
            onToggleCollabVis: () => {},
            onHoverAccount: () => {},
            onClickAccount: () => {},
          });
        };

        // #1: No `open` in rules -> zero airlock pills rendered across the membrane
        renderCanvas(rulesClosed, josephSeats, "lan:joseph", "owner", "r-1101-closed");
        const graph = dom.el("territory-graph");
        assert.equal(
          dom.findAll(graph, (n) => typeof n.attrs["data-airlock"] === "string").length,
          0,
          "must render zero airlocks when rules has no open entries",
        );

        // #3: On alice's page, omitted `user` resolves to line owner `lan:joseph`, keeping all 3 gates
        const aliceVisibleSeats = new Map<string, Record<string, unknown>>([
          [
            "dev",
            {
              seat: "dev",
              user: "lan:joseph",
              device_name: null,
              state: "idle",
              instance: "i1",
            },
          ],
          [
            "alice-desk",
            {
              seat: "alice-desk",
              user: "lan:alice",
              device_name: "alice-mac",
              state: "idle",
              instance: "i3",
            },
          ],
          [
            "alice-secret",
            {
              seat: "alice-secret",
              user: "lan:alice",
              device_name: "alice-mac",
              state: "idle",
              instance: "i4",
            },
          ],
          [
            "bob-qa",
            {
              seat: "bob-qa",
              user: "lan:bob",
              device_name: null,
              state: "idle",
              instance: "i5",
            },
          ],
        ]);
        renderCanvas(
          aliceCollabView,
          aliceVisibleSeats,
          "lan:alice",
          "collaborator",
          "r-1101-alice",
        );
        const aliceAirlocks = dom.findAll(
          graph,
          (n) => typeof n.attrs["data-airlock"] === "string",
        );
        assert.equal(
          aliceAirlocks.length,
          3,
          "alice's board must draw both gates with joseph plus bob's gate",
        );

        // #4: Permission lens dry-run inspector reflects unidirectional `open`
        const piEl = dom.el("perm-inspector");
        const devToAlice = renderPermissionInspector({
          doc: dom.doc as never,
          el: piEl as never,
          visible: true,
          rules: rulesOpen,
          objects: josephSeats,
          me: "lan:joseph",
          lineRole: "owner",
          actor: "dev",
          dryTarget: "alice-desk",
          dryTier: "turn",
          onChangeTarget: () => {},
          onChangeTier: () => {},
          onExitPermLens: () => {},
        });
        assert.equal(devToAlice.verdict, "allow");
        const devPiText = dom
          .findAll(piEl, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.match(devPiText, /Allowed · @dev → @alice-desk \(turn\)/);

        const devToSecret = renderPermissionInspector({
          doc: dom.doc as never,
          el: piEl as never,
          visible: true,
          rules: rulesOpen,
          objects: josephSeats,
          me: "lan:joseph",
          lineRole: "owner",
          actor: "dev",
          dryTarget: "alice-secret",
          dryTier: "passive",
          onChangeTarget: () => {},
          onChangeTier: () => {},
          onExitPermLens: () => {},
        });
        assert.equal(devToSecret.verdict, "deny");

        const bobToAlice = renderPermissionInspector({
          doc: dom.doc as never,
          el: piEl as never,
          visible: true,
          rules: rulesOpen,
          objects: josephSeats,
          me: "lan:joseph",
          lineRole: "owner",
          actor: "bob-qa",
          dryTarget: "alice-desk",
          dryTier: "passive",
          onChangeTarget: () => {},
          onChangeTier: () => {},
          onExitPermLens: () => {},
        });
        assert.equal(bobToAlice.verdict, "allow");

        const aliceToBob = renderPermissionInspector({
          doc: dom.doc as never,
          el: piEl as never,
          visible: true,
          rules: rulesOpen,
          objects: josephSeats,
          me: "lan:joseph",
          lineRole: "owner",
          actor: "alice-desk",
          dryTarget: "bob-qa",
          dryTier: "passive",
          onChangeTarget: () => {},
          onChangeTier: () => {},
          onExitPermLens: () => {},
        });
        assert.equal(aliceToBob.verdict, "deny");
        const reversePiText = dom
          .findAll(piEl, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.match(reversePiText, /Isolated · @alice-desk ✕ @bob-qa/);

        // #5 (#1112 @xihera review): neither `user: null` (#1134) nor an absent `user` (older local
        // process) on an off-computer seat is taken for `me`; only seats of this computer are mine without it.
        const mixedLegacyAndNullSeats = new Map<string, Record<string, unknown>>([
          ["local-null", { seat: "local-null", user: null, state: "idle", instance: "i1" }],
          ["local-legacy", { seat: "local-legacy", state: "working", instance: "i2" }],
          [
            "remote-null",
            {
              seat: "remote-null",
              user: null,
              device_name: null,
              remote_reason: null,
              state: "idle",
              instance: "i3",
            },
          ],
          [
            "remote-legacy",
            {
              seat: "remote-legacy",
              device_name: "mystery-box",
              remote_reason: null,
              account: "~/.claude-secret",
              state: "working",
              instance: "i4",
              signals: { quota_level: "at" },
            },
          ],
        ]);
        renderCanvas(
          rulesClosed,
          mixedLegacyAndNullSeats,
          "lan:joseph",
          "owner",
          "r-1101-legacy-null",
        );
        const badges = dom.findAll(dom.el("line-badges"), (n) => n.className.includes("lb-chip"));
        assert.equal(
          badges.some((b) => b.title.includes("devices")),
          false,
          "off-computer seats without user===me must not inflate own device count badge",
        );
        const collabChip = badges.find((b) => b.title.includes("collaborators"));
        assert.equal(
          collabChip?.title,
          "2 collaborators (isolated + open gates)",
          "me + unknown off-computer seats must count as 2 parties, never collapsed into me",
        );
        const railText = dom
          .findAll(dom.el("account-rail"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.equal(
          railText.includes("claude-secret"),
          false,
          "off-computer seats without user===me must not leak accounts into own #account-rail",
        );
        const legacyProbe = renderPermissionInspector({
          doc: dom.doc as never,
          el: piEl as never,
          visible: true,
          rules: rulesClosed,
          objects: mixedLegacyAndNullSeats,
          me: "lan:joseph",
          localDevice: "joseph-mac",
          lineRole: "owner",
          actor: "local-null",
          dryTarget: "remote-legacy",
          dryTier: "passive",
          onChangeTarget: () => {},
          onChangeTier: () => {},
          onExitPermLens: () => {},
        });
        assert.equal(legacyProbe.verdict, "deny");
      } finally {
        dom.restore();
      }
    });
  });

  describe("default All lines landing view", () => {
    it("serves #constellation-view visible and #territory-viewport hidden by default in index HTML", () => {
      const assets = uiAssets();
      const html = Buffer.from(assets.get("")?.body ?? "").toString("utf8");
      assert.match(html, /<div id="constellation-view" class="constellation-view">/);
      assert.match(html, /<div id="territory-viewport" class="territory-viewport"[^>]*\bhidden>/);
    });
  });
});
