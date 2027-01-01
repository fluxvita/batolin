import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isForeignSeat, territoryLayout } from "../src/ui/page/graph.js";
import { renderTerritoryCanvas } from "../src/ui/page/overview.js";
import { openGates } from "../src/ui/page/threads.js";

type FakeEl = {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  clientWidth: number;
  clientHeight: number;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  readonly childNodes: FakeEl[];
  listeners: Record<string, ((ev: unknown) => unknown)[]>;
  classList: {
    set: Set<string>;
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  parentNode: FakeEl | null;
  style: Record<string, string>;
  appendChild: (n: FakeEl) => FakeEl;
  append: (...ns: FakeEl[]) => void;
  prepend: (...ns: FakeEl[]) => void;
  replaceChildren: (...ns: FakeEl[]) => void;
  remove: () => void;
  addEventListener: (ev: string, fn: (e: unknown) => unknown) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
  getBoundingClientRect: () => { width: number; height: number; top: number; left: number };
};

function installFakeDom(ids: string[]) {
  const byId = new Map<string, FakeEl>();
  const makeEl = (tag: string, id = ""): FakeEl => {
    const set = new Set<string>();
    const node: FakeEl = {
      tag,
      id,
      className: "",
      textContent: "",
      hidden: false,
      clientWidth: 1120,
      clientHeight: 720,
      dataset: {},
      attrs: {},
      style: {},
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
        contains: (c) => set.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !set.has(c) : force;
          if (on) set.add(c);
          else set.delete(c);
        },
      },
      parentNode: null,
      appendChild: (n) => {
        n.parentNode = node;
        node.children.push(n);
        return n;
      },
      append: (...ns) => {
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
        }
      },
      prepend: (...ns) => {
        for (const n of ns) n.parentNode = node;
        node.children.unshift(...ns);
      },
      replaceChildren: (...ns) => {
        for (const c of node.children) c.parentNode = null;
        node.children = [];
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
        }
      },
      remove: () => {
        if (node.parentNode !== null) {
          const idx = node.parentNode.children.indexOf(node);
          if (idx >= 0) node.parentNode.children.splice(idx, 1);
          node.parentNode = null;
        }
      },
      addEventListener: (ev, fn) => {
        const list = node.listeners[ev] ?? [];
        list.push(fn);
        node.listeners[ev] = list;
      },
      setAttribute: (k, v) => {
        node.attrs[k] = v;
        if (k === "id") node.id = v;
        if (k === "class") node.className = v;
      },
      getAttribute: (k) => node.attrs[k] ?? null,
      removeAttribute: (k) => {
        delete node.attrs[k];
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ width: 1120, height: 720, top: 0, left: 0 }),
    };
    return node;
  };

  for (const id of ids) byId.set(id, makeEl("div", id));

  const doc = {
    body: makeEl("body"),
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (text: string) => {
      const n = makeEl("#text");
      n.textContent = text;
      return n;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
  };

  const g = globalThis as unknown as Record<string, unknown>;
  const prevDoc = g["document"];
  const prevWin = g["window"];
  const prevRaf = g["requestAnimationFrame"];
  const prevCaf = g["cancelAnimationFrame"];
  g["document"] = doc;
  g["window"] = {
    matchMedia: () => ({ matches: true }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g["requestAnimationFrame"] = (fn: () => void) => {
    fn();
    return 1;
  };
  g["cancelAnimationFrame"] = () => {};

  const findAll = (root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl[] => {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      if (pred(n)) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(root);
    return out;
  };

  return {
    doc,
    el: (id: string) => {
      const hit = doc.getElementById(id);
      if (hit === null) throw new Error(`missing fake element #${id}`);
      return hit;
    },
    findAll,
    restore: () => {
      if (prevDoc === undefined) delete g["document"];
      else g["document"] = prevDoc;
      if (prevWin === undefined) delete g["window"];
      else g["window"] = prevWin;
      if (prevRaf === undefined) delete g["requestAnimationFrame"];
      else g["requestAnimationFrame"] = prevRaf;
      if (prevCaf === undefined) delete g["cancelAnimationFrame"];
      else g["cancelAnimationFrame"] = prevCaf;
    },
  };
}

function assertNoOverlap(nodes: { name: string; x: number; y: number; w: number; h: number }[]) {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      if (!a || !b) continue;
      const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlap, false, `nodes ${a.name} and ${b.name} must not overlap`);
    }
  }
}

describe("batolin ui: proportional radial multi-person territory geometry", () => {
  it("splits 2-person lines vertically with a collaborator medallion and handles unknown-owner off-computer seats", () => {
    const lay = territoryLayout({
      objects: [
        { seat: "yiran-desk", user: "lan:yiran", state: "working", instance: "1" },
        {
          seat: "jasper-desk",
          user: "lan:jasper",
          state: "idle",
          instance: "2",
          device_name: null,
          remote_reason: null,
        },
      ],
      rules: {
        version: 3,
        view: "collaborator",
        open: [
          {
            from: { user: "lan:yiran", match: ["yiran-desk"] },
            to: { user: "lan:jasper", match: ["jasper-desk"] },
            deliver: "turn",
          },
        ],
      },
      localDevice: "mac-studio",
      me: "lan:yiran",
      width: 1100,
    });

    assert.equal(lay.team, true);
    assert.ok(lay.divider !== null, "2-person layout draws full-bleed vertical divider");
    assert.equal(lay.dividerRays.length, 0);
    assert.equal(lay.foreignOperators.length, 1);
    assert.equal(lay.foreignOperators[0]?.user, "lan:jasper");
    const ownNode = lay.nodes.find((n) => n.name === "yiran-desk");
    const foreignNode = lay.nodes.find((n) => n.name === "jasper-desk");
    assert.ok(ownNode !== undefined && foreignNode !== undefined);
    assert.equal(ownNode.isForeign, false);
    assert.equal(foreignNode.isForeign, true);
    assert.ok(
      ownNode.x + ownNode.w < lay.divider.x && foreignNode.x > lay.divider.x,
      "local and foreign seats stay on opposite sides of the vertical divider",
    );

    const unknownRemote = {
      seat: "mystery-seat",
      user: null,
      state: "idle",
      instance: "3",
      device_name: null,
      remote_reason: "offline",
    };
    const localNull = { seat: "local-desk", user: null, state: "working", instance: "1" };
    assert.equal(isForeignSeat(unknownRemote, "lan:yiran", "mac-studio"), true);
    assert.equal(isForeignSeat(localNull, "lan:yiran", "mac-studio"), false);

    const unknownLay = territoryLayout({
      objects: [localNull, unknownRemote],
      rules: { version: 3 },
      localDevice: "mac-studio",
      me: "lan:yiran",
      width: 1100,
    });
    assert.equal(unknownLay.team, true);
    assert.equal(unknownLay.foreignOperators.length, 1);
    assert.equal(unknownLay.foreignOperators[0]?.user, "unknown");
    assert.equal(unknownLay.nodes.find((n) => n.name === "mystery-seat")?.isForeign, true);
    assert.equal(unknownLay.nodes.find((n) => n.name === "mystery-seat")?.user, "unknown");
  });

  it("lays out 3-person, 4-person, and 5-person proportional radial sectors without overlaps and respects fop drag offsets", () => {
    const lay3 = territoryLayout({
      objects: [
        { seat: "me-1", user: "alice", state: "working", instance: "1" },
        { seat: "me-2", user: "alice", state: "idle", instance: "2" },
        { seat: "github", state: "connected" },
        {
          seat: "bob-1",
          user: "bob",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "3",
        },
        {
          seat: "cara-1",
          user: "cara",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "4",
        },
        {
          seat: "cara-2",
          user: "cara",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "5",
        },
      ],
      rules: { version: 3, star: { hub: "me-1" } },
      localDevice: "mac",
      me: "alice",
      width: 1200,
    });
    assert.equal(lay3.team, true);
    assert.equal(lay3.divider, null);
    assert.equal(lay3.dividerRays.length, 3);
    assert.equal(lay3.foreignOperators.length, 2);
    assert.equal(lay3.sources.length, 1);
    assert.equal(lay3.nodes.find((n) => n.name === "me-1")?.isHub, true);
    assertNoOverlap(lay3.nodes);

    const baseObjs = [
      { seat: "me-1", user: "alice", state: "working", instance: "1" },
      {
        seat: "bob-1",
        user: "bob",
        device_name: null,
        remote_reason: null,
        state: "idle",
        instance: "3",
      },
      {
        seat: "cara-1",
        user: "cara",
        device_name: null,
        remote_reason: null,
        state: "idle",
        instance: "4",
      },
    ];
    const lay3Base = territoryLayout({
      objects: baseObjs,
      rules: { version: 3 },
      localDevice: "mac",
      me: "alice",
      width: 1200,
    });
    const lay3Dragged = territoryLayout({
      objects: baseObjs,
      rules: { version: 3 },
      localDevice: "mac",
      me: "alice",
      width: 1200,
      nodeOffsets: new Map([["fop:bob", { dx: 40, dy: -20 }]]),
    });
    const bobBase = lay3Base.foreignOperators.find((f) => f.user === "bob");
    const bobMoved = lay3Dragged.foreignOperators.find((f) => f.user === "bob");
    assert.ok(bobBase !== undefined && bobMoved !== undefined);
    assert.equal(bobMoved.cx - bobBase.cx, 40);
    assert.equal(bobMoved.cy - bobBase.cy, -20);

    const lay4 = territoryLayout({
      objects: [
        { seat: "me-1", user: "alice", state: "idle", instance: "1" },
        { seat: "me-2", user: "alice", state: "idle", instance: "2" },
        { seat: "me-3", user: "alice", state: "idle", instance: "3" },
        {
          seat: "bob-1",
          user: "bob",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "4",
        },
        {
          seat: "cara-1",
          user: "cara",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "5",
        },
        {
          seat: "cara-2",
          user: "cara",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "6",
        },
        {
          seat: "dan-1",
          user: "dan",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "7",
        },
      ],
      rules: { version: 3 },
      localDevice: "mac",
      me: "alice",
      width: 1200,
    });
    assert.equal(lay4.team, true);
    assert.equal(lay4.dividerRays.length, 4);
    assert.equal(lay4.foreignOperators.length, 3);
    assertNoOverlap(lay4.nodes);

    const lay5 = territoryLayout({
      objects: [
        { seat: "me-1", user: "alice", state: "idle", instance: "1" },
        {
          seat: "bob-1",
          user: "bob",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "2",
        },
        {
          seat: "cara-1",
          user: "cara",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "3",
        },
        {
          seat: "dan-1",
          user: "dan",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "4",
        },
        {
          seat: "eva-1",
          user: "eva",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "5",
        },
        {
          seat: "eva-2",
          user: "eva",
          device_name: null,
          remote_reason: null,
          state: "idle",
          instance: "6",
        },
      ],
      rules: { version: 3 },
      localDevice: "mac",
      me: "alice",
      width: 1200,
    });
    assert.equal(lay5.team, true);
    assert.equal(lay5.dividerRays.length, 5);
    assert.equal(lay5.foreignOperators.length, 4);
    assertNoOverlap(lay5.nodes);
  });

  it("places cross-user open gates along radial boundaries without stacking bidirectional airlocks", () => {
    const objects = [
      { seat: "pm", user: "lan:alice", state: "working", instance: "1" },
      { seat: "api", user: "lan:alice", state: "idle", instance: "2" },
      {
        seat: "sam-core",
        user: "lan:sam",
        device_name: null,
        remote_reason: null,
        state: "idle",
        instance: "3",
      },
      {
        seat: "mia-qa",
        user: "lan:mia",
        device_name: null,
        remote_reason: null,
        state: "idle",
        instance: "4",
      },
    ];
    const rules = {
      version: 3,
      open: [
        {
          from: { user: "lan:alice", match: ["pm"] },
          to: { user: "lan:sam", match: ["sam-core"] },
          deliver: "turn",
        },
        {
          from: { user: "lan:sam", match: ["sam-core"] },
          to: { user: "lan:alice", match: ["pm"] },
          deliver: "turn",
        },
        {
          from: { user: "lan:alice", match: ["api"] },
          to: { user: "lan:mia", match: ["mia-qa"] },
          deliver: "turn",
        },
        {
          from: { user: "lan:sam", match: ["sam-core"] },
          to: { user: "lan:mia", match: ["mia-qa"] },
          deliver: "turn",
        },
      ],
    };
    const gates = openGates(rules, objects, "lan:alice", {
      localDevice: "alice-mac",
      role: "owner",
    });
    assert.equal(gates.length, 4);

    const lay = territoryLayout({
      objects,
      rules,
      openGatesList: gates,
      localDevice: "alice-mac",
      me: "lan:alice",
      width: 1200,
    });
    assert.equal(lay.dividerRays.length, 3);
    assert.equal(lay.gates.length, 4);
    assertNoOverlap(lay.nodes);

    // Bidirectional gates between lan:alice <-> lan:sam must not collapse onto identical coordinates
    const aliceSam = lay.gates.filter(
      (g) =>
        (g.fromUser === "lan:alice" && g.toUser === "lan:sam") ||
        (g.fromUser === "lan:sam" && g.toUser === "lan:alice"),
    );
    assert.equal(aliceSam.length, 2);
    const [g1, g2] = aliceSam;
    assert.ok(g1 !== undefined && g2 !== undefined);
    assert.ok(
      Math.hypot(g1.x - g2.x, g1.y - g2.y) >= 16,
      `bidirectional airlocks should stagger apart (got ${g1.x},${g1.y} vs ${g2.x},${g2.y})`,
    );
  });

  it("renders frameless collaborator medallions, radial rays, hub junction, and seat owner attributes in canvas DOM", () => {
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
      const objs = new Map<string, Record<string, unknown>>([
        ["alice-dev", { seat: "alice-dev", user: "lan:alice", state: "working", instance: "i1" }],
        [
          "bob-qa",
          {
            seat: "bob-qa",
            user: "lan:bob",
            device_name: null,
            remote_reason: null,
            state: "idle",
            instance: "i2",
          },
        ],
        [
          "mystery-off",
          {
            seat: "mystery-off",
            user: null,
            device_name: null,
            remote_reason: "offline",
            state: "stopped",
            instance: "i3",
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
        objects: objs,
        line: "team-line",
        lineRole: "owner",
        rules: { version: 3 },
        messages: new Map() as never,
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "alice-mac",
        me: "lan:alice",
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
        renderRev: "r-radial-dom",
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
      // Legacy outer territory boxes are suppressed when frameless medallions render
      assert.equal(dom.findAll(graph, (el) => el.className === "t-zone").length, 0);

      // 3-way radial divider rays + junction hub circle
      const rayGroup = dom.findAll(graph, (el) => el.className === "t-trust-axis is-y-split")[0];
      assert.ok(rayGroup !== undefined, "3-person board renders radial divider ray group");
      assert.equal(dom.findAll(rayGroup, (el) => el.className === "t-membrane-line").length, 3);
      assert.equal(dom.findAll(rayGroup, (el) => el.className === "t-membrane-hub").length, 1);

      // Draggable collaborator medallions for named and unknown owners
      const fops = dom.findAll(
        graph,
        (el) => typeof el.attrs["data-foreign-operator"] === "string",
      );
      assert.deepEqual(fops.map((el) => el.attrs["data-foreign-operator"]).sort(), [
        "lan:bob",
        "unknown",
      ]);
      const bobMedallion = fops.find((el) => el.attrs["data-foreign-operator"] === "lan:bob");
      const unknownMedallion = fops.find((el) => el.attrs["data-foreign-operator"] === "unknown");
      assert.equal(bobMedallion?.attrs["data-drag-key"], "fop:lan:bob");
      assert.equal(unknownMedallion?.attrs["data-drag-key"], "fop:unknown");
      assert.ok(unknownMedallion?.className.includes("is-unknown"));
      assert.equal(
        dom
          .findAll(unknownMedallion as FakeEl, (el) => el.className === "t-fop-label")
          .map((el) => el.textContent)
          .join(""),
        "UNKNOWN",
      );

      // Multi-person seat cards carry explicit data-seat-owner attributes
      const seatOwnerOf = (seatName: string) =>
        dom.findAll(graph, (el) => el.attrs["data-seat"] === seatName)[0]?.attrs["data-seat-owner"];
      assert.equal(seatOwnerOf("alice-dev"), "lan:alice");
      assert.equal(seatOwnerOf("bob-qa"), "lan:bob");
      assert.equal(seatOwnerOf("mystery-off"), "unknown");
    } finally {
      dom.restore();
    }
  });

  it('labels transparent foreign enclosures with device_name: null as "computer not named" instead of fabricating a -host name', () => {
    const objects = [
      { seat: "alice-dev", user: "lan:alice", state: "working", instance: "1" },
      {
        seat: "bob-unnamed",
        user: "lan:bob",
        device_name: null,
        remote_reason: null,
        state: "idle",
        instance: "2",
      },
      {
        seat: "bob-named",
        user: "lan:bob",
        device_name: "bob-studio",
        remote_reason: null,
        state: "idle",
        instance: "3",
      },
    ];
    const collabVisibility = new Map<string, "blackbox" | "transparent">([
      ["lan:bob", "transparent"],
    ]);

    const lay = territoryLayout({
      objects,
      rules: { version: 3 },
      localDevice: "alice-mac",
      me: "lan:alice",
      width: 1120,
      collabVisibility,
    });
    const foreignEncls = lay.enclosures.filter((e) => e.isForeign);
    assert.deepEqual(foreignEncls.map((e) => e.name).sort(), ["bob-studio", "computer not named"]);
    assert.equal(
      foreignEncls.some((e) => e.name.includes("-host")),
      false,
      "must never fabricate a synthetic -host computer name",
    );
    assert.equal(
      lay.nodes.find((n) => n.name === "bob-unnamed")?.device,
      null,
      "unnamed remote seat node keeps device: null",
    );
    assert.equal(lay.nodes.find((n) => n.name === "bob-named")?.device, "bob-studio");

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
        objects: new Map(objects.map((o) => [String(o.seat), o])),
        line: "team-line",
        lineRole: "owner",
        rules: { version: 3 },
        messages: new Map() as never,
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "alice-mac",
        me: "lan:alice",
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
        collabVisibility,
        nodeOffsets: new Map(),
        renderRev: "r-unnamed-encl",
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
      const enclLabels = dom
        .findAll(graph, (el) => el.className === "t-encl-name")
        .map((el) => el.textContent);
      assert.ok(
        enclLabels.includes("computer not named"),
        `expected "computer not named" enclosure header, got: ${enclLabels.join(", ")}`,
      );
      assert.equal(
        enclLabels.some((lbl) => lbl.includes("-host")),
        false,
        `rendered enclosure headers must not contain fabricated -host name: ${enclLabels.join(", ")}`,
      );
    } finally {
      dom.restore();
    }
  });
});
