import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { initCanvasPanZoom } from "../src/ui/page/canvas-camera.js";
import { deriveRescueSeats } from "../src/ui/page/graph.js";
import { renderTerritoryCanvas } from "../src/ui/page/overview.js";

type FakeEl = {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  title: string;
  dataset: Record<string, string>;
  style: Record<string, string> & { setProperty: (k: string, v: string) => void };
  attrs: Record<string, string>;
  children: FakeEl[];
  readonly childNodes: FakeEl[];
  listeners: Record<string, ((e?: unknown) => unknown)[]>;
  classList: {
    set: Set<string>;
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  parentNode: FakeEl | null;
  parentElement: FakeEl | null;
  firstChild: FakeEl | null;
  clientWidth: number;
  offsetWidth: number;
  offsetHeight: number;
  getBoundingClientRect: () => {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  append: (...ns: FakeEl[]) => void;
  appendChild: (n: FakeEl) => FakeEl;
  replaceChildren: (...ns: FakeEl[]) => void;
  remove: () => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  addEventListener: (ev: string, fn: (e?: unknown) => unknown) => void;
  closest: (sel: string) => FakeEl | null;
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
  dispatch: (ev: string, payload?: Record<string, unknown>) => Promise<void>;
};

function installFakeDom(ids: string[]) {
  const prevDoc = (globalThis as Record<string, unknown>)["document"];
  const prevWin = (globalThis as Record<string, unknown>)["window"];
  const prevBody = prevDoc ? (prevDoc as Record<string, unknown>)["body"] : undefined;
  const byId = new Map<string, FakeEl>();

  const makeEl = (tag: string, id = ""): FakeEl => {
    const set = new Set<string>();
    const styleObj = {} as Record<string, string> & { setProperty: (k: string, v: string) => void };
    Object.defineProperty(styleObj, "setProperty", {
      enumerable: false,
      configurable: true,
      writable: true,
      value(this: Record<string, string>, k: string, v: string) {
        this[k] = v;
      },
    });
    const node: FakeEl = {
      tag,
      id,
      className: "",
      textContent: "",
      hidden: false,
      disabled: false,
      title: "",
      dataset: {},
      style: styleObj,
      attrs: {},
      children: [],
      get childNodes() {
        return node.children;
      },
      listeners: {},
      classList: {
        set,
        add: (...cs) => {
          for (const c of cs) set.add(c);
        },
        remove: (...cs) => {
          for (const c of cs) set.delete(c);
        },
        contains: (c) => set.has(c) || node.className.split(/\s+/).includes(c),
        toggle: (c, force) => {
          const on = force === undefined ? !set.has(c) : force;
          if (on) set.add(c);
          else set.delete(c);
        },
      },
      parentNode: null,
      get parentElement() {
        return node.parentNode;
      },
      get firstChild() {
        return node.children[0] ?? null;
      },
      clientWidth: 1000,
      offsetWidth: 200,
      offsetHeight: 48,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 1200,
        bottom: 800,
        width: 1200,
        height: 800,
      }),
      append: (...ns) => {
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
        }
      },
      appendChild: (n) => {
        n.parentNode = node;
        node.children.push(n);
        return n;
      },
      replaceChildren: (...ns) => {
        for (const prev of node.children) prev.parentNode = null;
        for (const n of ns) n.parentNode = node;
        node.children = [...ns];
      },
      remove: () => {
        if (node.parentNode === null) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      setAttribute: (k, v) => {
        node.attrs[k] = String(v);
        if (k === "class") {
          node.className = String(v);
          set.clear();
          for (const c of String(v).split(/\s+/).filter(Boolean)) set.add(c);
        }
      },
      getAttribute: (k) =>
        k === "class" ? (node.attrs["class"] ?? node.className) : (node.attrs[k] ?? null),
      removeAttribute: (k) => {
        delete node.attrs[k];
      },
      addEventListener: (ev, fn) => {
        const list = node.listeners[ev] ?? [];
        list.push(fn);
        node.listeners[ev] = list;
      },
      closest: (sel) => {
        let cur: FakeEl | null = node;
        while (cur !== null) {
          if (sel.startsWith(".") && cur.classList.contains(sel.slice(1))) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelector: (sel) => {
        if (sel === "svg") return findAll(node, (n) => n.tag === "svg")[0] ?? null;
        if (sel.startsWith(".")) {
          const cls = sel.slice(1);
          return (
            findAll(node, (n) => (n.attrs["class"] ?? n.className).split(/\s+/).includes(cls))[0] ??
            null
          );
        }
        return null;
      },
      querySelectorAll: () => [],
      dispatch: async (ev, payload = {}) => {
        const event = {
          preventDefault: () => {},
          stopPropagation: () => {},
          target: node,
          ...payload,
        };
        for (const fn of node.listeners[ev] ?? []) {
          await fn(event);
        }
      },
    };
    return node;
  };

  const findAll = (root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl[] => {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      if (pred(n)) out.push(n);
      for (const ch of n.children) walk(ch);
    };
    walk(root);
    return out;
  };

  for (const id of ids) byId.set(id, makeEl("div", id));
  const body = makeEl("body");

  const doc = {
    body,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (text: string) => {
      const n = makeEl("#text");
      n.textContent = text;
      return n;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (_sel: string): FakeEl | null => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };

  const win = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  (globalThis as Record<string, unknown>)["document"] = doc;
  (globalThis as Record<string, unknown>)["window"] = win;

  return {
    doc,
    el: (id: string) => {
      const found = byId.get(id);
      if (found === undefined) throw new Error(`missing fake el ${id}`);
      return found;
    },
    findAll,
    restore: () => {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>)["document"];
      else {
        (globalThis as Record<string, unknown>)["document"] = prevDoc;
        if (prevBody !== undefined) (prevDoc as Record<string, unknown>)["body"] = prevBody;
      }
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>)["window"];
      else (globalThis as Record<string, unknown>)["window"] = prevWin;
    },
  };
}

describe("stacked pool deck (166x54), local fold chips, live rescue flames, and wide fitToView", () => {
  it("renders 166x54 stacked deck pools, local fold chip for 1 expanded pool, and Fold all only at 2+ active pools", async () => {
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
      const makeSeat = (seat: string, state: string, device_name: string, host = "codex") => ({
        seat,
        user: "lan:alice",
        instance: "1.1",
        state,
        device_name,
        host,
      });
      const objects = new Map<string, Record<string, unknown>>([
        ["lead", makeSeat("lead", "working", "mac-a", "claude-code")],
        ["qa-1", makeSeat("qa-1", "working", "mac-b")],
        ["qa-2", makeSeat("qa-2", "idle", "mac-b")],
        ["qa-3", makeSeat("qa-3", "idle", "mac-b")],
        ["qa-4", makeSeat("qa-4", "idle", "mac-b")],
        ["qa-5", makeSeat("qa-5", "idle", "mac-b")],
        ["w-1", makeSeat("w-1", "working", "linux-c")],
        ["w-2", makeSeat("w-2", "idle", "linux-c")],
        ["w-3", makeSeat("w-3", "idle", "linux-c")],
        ["w-4", makeSeat("w-4", "idle", "linux-c")],
        ["w-5", makeSeat("w-5", "idle", "linux-c")],
      ]);
      const wcDevices = new Map<string, string[]>([
        ["mac-b", ["qa"]],
        ["linux-c", ["w"]],
      ]);
      let collapsedAll = 0;
      let toggledPool = "";

      const renderWith = (exp: Set<string>) =>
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
          line: "scale-fleet",
          rules: { star: { hub: "lead" } },
          messages: new Map(),
          threads: new Map(),
          seenPairs: new Set(),
          localDevice: "mac-a",
          me: "lan:alice",
          localAccounts: [],
          lens: "flow",
          permActor: "__person__",
          permDryTarget: "",
          permDryVerdict: null,
          showRules: false,
          activeOnly: false,
          selectedSeat: null,
          selectedNodes: new Set(),
          highlightedThread: null,
          highlightAccount: null,
          expandedPools: exp,
          collabVisibility: new Map(),
          nodeOffsets: new Map(),
          wildcardDevices: wcDevices,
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
          onTogglePool: (k) => {
            toggledPool = k;
          },
          onCollapseAllPools: () => {
            collapsedAll += 1;
          },
          onToggleCollabVis: () => {},
          onHoverAccount: () => {},
          onClickAccount: () => {},
        });

      const collapsedLay = renderWith(new Set());
      assert.equal(collapsedLay.pools.length, 2, "expected 2 collapsed wildcard pools");
      assert.equal(collapsedLay.pools[0]?.w, 166);
      assert.equal(collapsedLay.pools[0]?.h, 54);
      assert.equal(
        dom.findAll(dom.el("territory-graph"), (n) =>
          (n.attrs["class"] ?? n.className).includes("t-pool-deck-1"),
        ).length,
        2,
        "expected stepped card-deck backing layers on stacked pools",
      );
      const qaPoolKey = collapsedLay.pools.find((p) => p.prefix === "qa-*")?.key;
      const wPoolKey = collapsedLay.pools.find((p) => p.prefix === "w-*")?.key;
      assert.ok(qaPoolKey && wPoolKey);

      // 1 expanded pool -> local enclosure fold chip renders, global Fold all stays hidden
      const expanded = new Set<string>([qaPoolKey]);
      renderWith(expanded);
      const localFoldBtns = dom.findAll(dom.el("territory-graph"), (n) =>
        (n.attrs["class"] ?? n.className).includes("t-encl-fold-btn"),
      );
      assert.equal(localFoldBtns.length, 1, "expected 1 local enclosure fold button");
      assert.equal(
        dom.findAll(dom.el("canvas-meta"), (n) => n.className.includes("pool-collapse-pill"))
          .length,
        0,
        "global Fold all stays hidden when only 1 pool is expanded",
      );
      await localFoldBtns[0]?.dispatch("click");
      assert.equal(toggledPool, qaPoolKey);

      // 2 expanded pools -> global Fold all (2) appears alongside local fold chips
      expanded.add(wPoolKey);
      renderWith(expanded);
      const globalFold = dom.findAll(dom.el("canvas-meta"), (n) =>
        n.className.includes("pool-collapse-pill"),
      );
      assert.equal(globalFold.length, 1);
      assert.equal(globalFold[0]?.textContent, "Fold all (2)");
      await globalFold[0]?.dispatch("click");
      assert.equal(collapsedAll, 1);
    } finally {
      dom.restore();
    }
  });

  it("derives live rescue flames strictly from real fault/overload signals and mounts flames as siblings of .t-node", () => {
    const objects = new Map<string, Record<string, unknown>>([
      [
        "broken",
        { seat: "broken", user: "lan:alice", instance: "1", state: "failed", host: "codex" },
      ],
      [
        "hot",
        {
          seat: "hot",
          user: "lan:alice",
          instance: "1",
          state: "working",
          host: "claude-code",
          signals: { context: { state: "known", used_percent: 90 } },
        },
      ],
      [
        "stuck",
        {
          seat: "stuck",
          user: "lan:alice",
          instance: "1",
          state: "blocked",
          host: "codex",
          failed_deliveries: 2,
        },
      ],
      [
        "healthy",
        {
          seat: "healthy",
          user: "lan:alice",
          instance: "1",
          state: "working",
          host: "codex",
          signals: { context: { state: "known", used_percent: 30 } },
        },
      ],
      [
        "foreign-fail",
        { seat: "foreign-fail", user: "lan:bob", instance: "1", state: "failed", host: "codex" },
      ],
    ]);

    const rescues = deriveRescueSeats(objects, "lan:alice");
    assert.deepEqual([...rescues.keys()].sort(), ["broken", "hot", "stuck"]);
    assert.ok(rescues.get("broken")?.taskTitle.includes("failed"));
    assert.ok(rescues.get("hot")?.taskTitle.includes("90%"));
    assert.ok(rescues.get("stuck")?.taskTitle.includes("2 undelivered"));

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
        line: "ops",
        rules: null,
        messages: new Map(),
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "mac-a",
        me: "lan:alice",
        localAccounts: [],
        lens: "flow",
        permActor: "__person__",
        permDryTarget: "",
        permDryVerdict: null,
        showRules: false,
        activeOnly: false,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: null,
        highlightAccount: null,
        expandedPools: new Set(),
        ephemeralSeats: rescues,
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

      const graph = dom.el("territory-graph");
      const brokenNode = dom.findAll(graph, (n) => n.attrs["data-seat"] === "broken")[0];
      const brokenFlame = dom.findAll(graph, (n) => n.attrs["data-ephemeral-seat"] === "broken")[0];
      assert.ok(brokenNode !== undefined && brokenFlame !== undefined);
      assert.equal(
        dom.findAll(brokenNode, (n) => n.attrs["data-ephemeral-seat"] === "broken").length,
        0,
        "rescue flame must be a sibling of .t-node so seat bounding box stays 166x54",
      );
      assert.equal(brokenFlame.parentNode, brokenNode.parentNode);
    } finally {
      dom.restore();
    }
  });

  it("excludes unknown-owner off-computer seats (#1134) from deriveRescueSeats while keeping own local and remote seats", () => {
    const objects = new Map<string, Record<string, unknown>>([
      [
        "own-local-legacy",
        {
          seat: "own-local-legacy",
          user: null,
          device_name: "mac-a",
          instance: "1",
          state: "failed",
          host: "codex",
        },
      ],
      [
        "own-remote",
        {
          seat: "own-remote",
          user: "lan:alice",
          device_name: "mac-b",
          remote_reason: "hub",
          instance: "1",
          state: "failed",
          host: "codex",
        },
      ],
      [
        "unknown-off-computer",
        {
          seat: "unknown-off-computer",
          user: null,
          device_name: "mac-b",
          instance: "1",
          state: "failed",
          host: "codex",
        },
      ],
      [
        "unknown-offline",
        {
          seat: "unknown-offline",
          user: null,
          remote_reason: "offline",
          instance: "1",
          state: "failed",
          host: "codex",
        },
      ],
      [
        "collab-fail",
        {
          seat: "collab-fail",
          user: "lan:bob",
          device_name: "bob-mac",
          instance: "1",
          state: "failed",
          host: "codex",
        },
      ],
    ]);

    const rescues = deriveRescueSeats(objects, "lan:alice", "mac-a");
    assert.deepEqual([...rescues.keys()].sort(), ["own-local-legacy", "own-remote"]);
  });

  it("collapses multiple expanded pools on one device into a single bounded Fold (N) chip with keyboard support and syncs rescue flame dim/hover", async () => {
    const objects = new Map<string, Record<string, unknown>>([
      [
        "broken",
        {
          seat: "broken",
          user: "lan:alice",
          device_name: "macbook-pro-studio",
          instance: "1",
          state: "failed",
          host: "codex",
        },
      ],
      [
        "peer",
        {
          seat: "peer",
          user: "lan:alice",
          device_name: "mac-a",
          instance: "1",
          state: "working",
          host: "codex",
        },
      ],
      [
        "other-dev-worker",
        {
          seat: "other-dev-worker",
          user: "lan:alice",
          device_name: "mac-a",
          instance: "1",
          state: "working",
          host: "codex",
        },
      ],
      [
        "idle-fail",
        {
          seat: "idle-fail",
          user: "lan:alice",
          device_name: "macbook-pro-studio",
          instance: "1",
          state: "idle",
          host: "codex",
          signals: { context: { state: "known", used_percent: 88 } },
        },
      ],
    ]);
    for (let i = 1; i <= 4; i++) {
      objects.set(`alpha-${i}`, {
        seat: `alpha-${i}`,
        user: "lan:alice",
        device_name: "macbook-pro-studio",
        instance: String(i),
        state: "idle",
        host: "codex",
      });
      objects.set(`beta-${i}`, {
        seat: `beta-${i}`,
        user: "lan:alice",
        device_name: "macbook-pro-studio",
        instance: String(i),
        state: "idle",
        host: "codex",
      });
    }

    const rules = {
      version: 2,
      star: { hub: "peer" },
    };

    const rescues = deriveRescueSeats(objects, "lan:alice", "mac-a");
    assert.deepEqual([...rescues.keys()].sort(), ["broken", "idle-fail"]);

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
      const foldedBatches: string[][] = [];
      // First pass to discover exact pool keys on macbook-pro-studio
      const initialLay = renderTerritoryCanvas({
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
        line: "fleet",
        objects,
        rules,
        localDevice: "mac-a",
        me: "lan:alice",
        threads: new Map(),
        messages: new Map(),
        localAccounts: [],
        seenPairs: new Set(),
        lens: "flow",
        permActor: "__person__",
        permDryTarget: "",
        permDryVerdict: null,
        showRules: false,
        activeOnly: false,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: null,
        highlightAccount: null,
        expandedPools: new Set(),
        ephemeralSeats: rescues,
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
      const poolKeys = initialLay.pools.map((p) => p.key);
      assert.equal(poolKeys.length, 2);

      // Re-render with BOTH pools expanded and activeOnly=true (so idle-fail is dimmed!)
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
        line: "fleet",
        objects,
        rules,
        localDevice: "mac-a",
        me: "lan:alice",
        threads: new Map(),
        messages: new Map(),
        localAccounts: [],
        seenPairs: new Set(),
        lens: "flow",
        permActor: "__person__",
        permDryTarget: "",
        permDryVerdict: null,
        showRules: false,
        activeOnly: true,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: null,
        highlightAccount: null,
        expandedPools: new Set(poolKeys),
        ephemeralSeats: rescues,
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
        onFoldPools: (keys) => {
          foldedBatches.push([...keys].sort());
        },
        onToggleCollabVis: () => {},
        onHoverAccount: () => {},
        onClickAccount: () => {},
      });

      const graph = dom.el("territory-graph");
      const foldBtns = dom.findAll(graph, (n) => n.classList.contains("t-encl-fold-btn"));
      assert.equal(
        foldBtns.length,
        1,
        "2 expanded pools on the same enclosure collapse into 1 combined Fold (2) chip",
      );
      const foldBtn = foldBtns[0];
      assert.ok(foldBtn !== undefined);
      assert.equal(foldBtn.attrs["data-fold-pool"], "all-encl");
      const foldTxt = dom.findAll(foldBtn, (n) => n.classList.contains("t-encl-fold-txt"))[0];
      assert.equal(foldTxt?.textContent, "Fold (2)");
      const foldRect = dom.findAll(foldBtn, (n) => n.classList.contains("t-encl-fold-bg"))[0];
      const encl = foldBtn.closest(".t-encl-group");
      assert.ok(foldRect !== undefined && encl !== null);
      const devNameEl = dom.findAll(encl, (n) => n.classList.contains("t-encl-name"))[0];
      assert.ok(devNameEl !== undefined);
      const nameRightEst =
        Number(devNameEl.attrs["x"]) + Math.ceil(devNameEl.textContent.length * 7) + 8;
      assert.ok(
        Number(foldRect.attrs["x"]) >= nameRightEst,
        `fold chip x=${foldRect.attrs["x"]} must clear device name right=${nameRightEst}`,
      );

      // Keyboard Enter folds all expanded pools on that enclosure
      await foldBtn.dispatch("keydown", { key: "Enter" });
      assert.deepEqual(foldedBatches, [[...poolKeys].sort()]);

      // Dimming & hover focus sync on .t-rescue-flame
      const brokenNode = dom.findAll(graph, (n) => n.attrs["data-seat"] === "broken")[0];
      const brokenFlame = dom.findAll(graph, (n) => n.attrs["data-ephemeral-seat"] === "broken")[0];
      const idleFlame = dom.findAll(
        graph,
        (n) => n.attrs["data-ephemeral-seat"] === "idle-fail",
      )[0];
      assert.ok(brokenNode !== undefined && brokenFlame !== undefined && idleFlame !== undefined);
      assert.equal(
        idleFlame.classList.contains("is-dim"),
        true,
        "dimmed seat must dim its sibling rescue flame too",
      );
      assert.equal(brokenFlame.classList.contains("is-dim"), false);

      const svg = dom.findAll(graph, (n) => n.tag === "svg")[0];
      assert.ok(svg !== undefined);
      await brokenNode.dispatch("mouseenter", { clientX: 80, clientY: 80 });
      assert.equal(svg.classList.contains("is-seat-hover"), true);
      assert.equal(brokenFlame.classList.contains("is-hover-peer"), true);

      // Moving pointer from seat card onto its sibling rescue flame preserves hover focus
      await brokenNode.dispatch("mouseleave", { relatedTarget: brokenFlame });
      assert.equal(svg.classList.contains("is-seat-hover"), true);
      assert.equal(brokenFlame.classList.contains("is-hover-peer"), true);

      // Leaving rescue flame to empty canvas clears hover focus
      await brokenFlame.dispatch("mouseleave", { relatedTarget: svg });
      assert.equal(svg.classList.contains("is-seat-hover"), false);
      assert.equal(brokenFlame.classList.contains("is-hover-peer"), false);
    } finally {
      dom.restore();
    }
  });

  it("keeps wide-screen fitToView centered (tx=0) when board clears left padding and shifts only when constrained", () => {
    const dom = installFakeDom([
      "territory-viewport",
      "territory-world",
      "constellation-view",
      "marquee-box",
    ]);
    try {
      const vp = dom.el("territory-viewport");
      const world = dom.el("territory-world");
      const svg = dom.doc.createElement("svg");
      svg.setAttribute("width", "700");
      svg.setAttribute("height", "360");
      world.append(svg);

      const rail = dom.doc.createElement("aside");
      rail.id = "line-rail";
      rail.hidden = false;
      rail.getBoundingClientRect = () => ({
        left: 0,
        top: 0,
        right: 72,
        bottom: 800,
        width: 72,
        height: 800,
      });
      dom.doc.querySelector = (sel: string) => (sel === "#line-rail" ? rail : null);
      vp.getBoundingClientRect = () => ({
        left: 0,
        top: 0,
        right: 1400,
        bottom: 800,
        width: 1400,
        height: 800,
      });

      type CamEl = Parameters<typeof initCanvasPanZoom>[0];
      const ctrl = initCanvasPanZoom(
        vp as unknown as CamEl,
        world as unknown as CamEl,
        dom.el("constellation-view") as unknown as CamEl,
        dom.el("marquee-box") as unknown as CamEl,
        {
          isConstellation: () => false,
          getToolMode: () => "pan",
          onEnterConstellation: () => {},
          onExitConstellation: () => {},
          onCameraChange: () => {},
          onMarqueeSelect: () => {},
          onClearSelection: () => {},
        },
      );

      ctrl.fitToView({}, false);
      assert.equal(ctrl.getCamera().tx, 0, "wide screen must stay centered without needless shift");

      vp.getBoundingClientRect = () => ({
        left: 0,
        top: 0,
        right: 780,
        bottom: 800,
        width: 780,
        height: 800,
      });
      ctrl.fitToView({}, false);
      assert.ok(ctrl.getCamera().tx > 0, "constrained screen shifts right to clear left padding");
    } finally {
      dom.restore();
    }
  });
});
