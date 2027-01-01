import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clearCanvasPlaneAnimations,
  initCanvasPanZoom,
  transitionCanvasModePlane,
} from "../src/ui/page/canvas-camera.js";
import {
  computeLineRelation,
  playPoolFlipAnimation,
  playSpatialOrbFlight,
  renderLineRail,
  resetRailPeek,
} from "../src/ui/page/line-rail.js";

interface FakeEl {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  tabIndex: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  dataset: Record<string, string>;
  style: Record<string, string> & { setProperty: (k: string, v: string) => void };
  attrs: Record<string, string>;
  children: FakeEl[];
  readonly childNodes: FakeEl[];
  parentNode: FakeEl | null;
  classList: {
    add: (...cs: string[]) => void;
    remove: (...cs: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  appendChild: (n: FakeEl) => FakeEl;
  append: (...ns: FakeEl[]) => void;
  replaceChildren: (...ns: FakeEl[]) => void;
  remove: () => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  hasAttribute: (k: string) => boolean;
  addEventListener: (ev: string, fn: (e: unknown) => void) => void;
  removeEventListener: (ev: string, fn: (e: unknown) => void) => void;
  dispatch: (ev: string, payload?: Record<string, unknown>) => Promise<void>;
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
  getBoundingClientRect: () => {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  getAnimations?: () => Array<{ cancel: () => void }>;
  animate?: (
    keyframes: unknown[],
    opts?: unknown,
  ) => { onfinish: (() => void) | null; cancel: () => void };
}

function matchSimpleSelector(node: FakeEl, sel: string): boolean {
  const s = sel.trim();
  if (s === "") return false;
  if (s.startsWith("#")) return node.id === s.slice(1);
  if (s.startsWith(".")) {
    const cls = s.slice(1);
    return (node.attrs["class"] ?? node.className).split(/\s+/).includes(cls);
  }
  const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(s);
  if (attrMatch !== null) {
    const key = attrMatch[1] ?? "";
    const expected = attrMatch[2];
    const actual = node.getAttribute(key);
    return expected === undefined ? actual !== null : actual === expected;
  }
  return node.tag.toLowerCase() === s.toLowerCase();
}

function installFakeDom(ids: string[]) {
  const byId = new Map<string, FakeEl>();

  const makeEl = (tag: string, id = ""): FakeEl => {
    const set = new Set<string>();
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const styleObj = {} as Record<string, string> & { setProperty: (k: string, v: string) => void };
    Object.defineProperty(styleObj, "setProperty", {
      enumerable: false,
      configurable: true,
      writable: true,
      value(this: Record<string, string>, k: string, v: string) {
        this[k] = v;
      },
    });
    const setClassesFromString = (raw: string) => {
      set.clear();
      for (const part of String(raw).split(/\s+/)) {
        if (part) set.add(part);
      }
    };
    const node: FakeEl = {
      tag,
      id,
      get className() {
        return [...set].join(" ");
      },
      set className(val: string) {
        setClassesFromString(val);
      },
      textContent: "",
      hidden: false,
      tabIndex: 0,
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      dataset: {},
      style: styleObj,
      attrs: {},
      children: [],
      get childNodes() {
        return node.children;
      },
      parentNode: null,
      rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
      classList: {
        add: (...cs: string[]) => {
          for (const c of cs) {
            if (c) set.add(c);
          }
        },
        remove: (...cs: string[]) => {
          for (const c of cs) set.delete(c);
        },
        contains: (c: string) => set.has(c),
        toggle: (c: string, force?: boolean) => {
          const want = force === undefined ? !set.has(c) : force;
          if (want) set.add(c);
          else set.delete(c);
        },
      },
      appendChild: (child: FakeEl) => {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      append: (...ns: FakeEl[]) => {
        for (const c of ns) {
          c.parentNode = node;
          node.children.push(c);
        }
      },
      replaceChildren: (...ns: FakeEl[]) => {
        node.children = [];
        for (const c of ns) {
          c.parentNode = node;
          node.children.push(c);
        }
      },
      remove: () => {
        if (node.parentNode !== null) {
          node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
          node.parentNode = null;
        }
      },
      setAttribute: (k: string, v: string) => {
        node.attrs[k] = String(v);
        if (k === "class") {
          setClassesFromString(String(v));
        } else if (k === "id") {
          node.id = String(v);
          byId.set(node.id, node);
        }
      },
      getAttribute: (k: string) => {
        if (k === "class") return node.className || null;
        return Object.hasOwn(node.attrs, k) ? (node.attrs[k] ?? null) : null;
      },
      removeAttribute: (k: string) => {
        delete node.attrs[k];
      },
      hasAttribute: (k: string) => Object.hasOwn(node.attrs, k),
      addEventListener: (ev: string, fn: (e: unknown) => void) => {
        const list = listeners.get(ev) ?? [];
        list.push(fn);
        listeners.set(ev, list);
      },
      removeEventListener: (ev: string, fn: (e: unknown) => void) => {
        const list = listeners.get(ev);
        if (list !== undefined) {
          listeners.set(
            ev,
            list.filter((f) => f !== fn),
          );
        }
      },
      dispatch: async (ev: string, payload: Record<string, unknown> = {}) => {
        const list = listeners.get(ev) ?? [];
        const eventObj = {
          preventDefault: () => {},
          stopPropagation: () => {},
          target: node,
          currentTarget: node,
          ...payload,
        };
        for (const fn of list) {
          await fn(eventObj);
        }
      },
      querySelector: (sel: string) => node.querySelectorAll(sel)[0] ?? null,
      querySelectorAll: (sel: string) => {
        const out: FakeEl[] = [];
        const walk = (n: FakeEl) => {
          for (const c of n.children) {
            if (matchSimpleSelector(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      getBoundingClientRect: () => ({ ...node.rect }),
    };
    if (id !== "") byId.set(id, node);
    return node;
  };

  const body = makeEl("body");
  for (const id of ids) {
    body.appendChild(makeEl("div", id));
  }

  const doc = {
    body,
    hidden: false,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  };

  const winListeners = new Map<string, Array<(e: unknown) => void>>();
  const win = {
    devicePixelRatio: 1,
    innerWidth: 1440,
    innerHeight: 900,
    matchMedia: () => ({ matches: false }),
    addEventListener: (ev: string, fn: (e: unknown) => void) => {
      const list = winListeners.get(ev) ?? [];
      list.push(fn);
      winListeners.set(ev, list);
    },
    removeEventListener: (ev: string, fn: (e: unknown) => void) => {
      const list = winListeners.get(ev);
      if (list !== undefined) {
        winListeners.set(
          ev,
          list.filter((f) => f !== fn),
        );
      }
    },
  };

  const g = globalThis as Record<string, unknown>;
  const prevDoc = g["document"];
  const prevWin = g["window"];
  const prevMatchMedia = g["matchMedia"];
  const prevCancelRaf = g["cancelAnimationFrame"];

  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "matchMedia", {
    value: win.matchMedia,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "cancelAnimationFrame", {
    value: () => {},
    configurable: true,
    writable: true,
  });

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
    body,
    makeEl,
    findAll,
    el: (id: string) => {
      const found = byId.get(id);
      assert.ok(found !== undefined, `missing fake element #${id}`);
      return found;
    },
    restore: () => {
      Object.defineProperty(globalThis, "document", {
        value: prevDoc,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "window", {
        value: prevWin,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "matchMedia", {
        value: prevMatchMedia,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "cancelAnimationFrame", {
        value: prevCancelRaf,
        configurable: true,
        writable: true,
      });
    },
  };
}

describe("vertical line-tab rail and plane transitions", () => {
  it("computes device/quota/hot-quota relations and renders soft-body sphere drawer for 12 lines", async () => {
    const resources = {
      devices: [
        {
          id: "dev:mac-studio",
          kind: "device" as const,
          label: "mac-studio",
          sub: "local",
          local: true,
          level: "ok" as const,
          lines: [
            { line: "alpha", seats: 2, working: 1, blocked: 0 },
            { line: "beta", seats: 2, working: 1, blocked: 0 },
            { line: "gamma", seats: 1, working: 0, blocked: 0 },
          ],
          totalSeats: 5,
          contended: true,
        },
      ],
      quotas: [
        {
          id: "q:work",
          kind: "quota" as const,
          label: "work",
          sub: "100%",
          host: "claude-code",
          usedPct: 100,
          level: "at" as const,
          lines: [
            { line: "alpha", seats: 2, working: 1, blocked: 0 },
            { line: "beta", seats: 2, working: 1, blocked: 0 },
          ],
          totalSeats: 4,
          contended: true,
        },
      ],
    };

    const relAB = computeLineRelation("alpha", "beta", resources);
    assert.deepEqual(relAB.devices, ["mac-studio"]);
    assert.deepEqual(relAB.quotas, ["work"]);
    assert.deepEqual(relAB.hotQuotas, ["work"]);

    const relAG = computeLineRelation("alpha", "gamma", resources);
    assert.deepEqual(relAG.devices, ["mac-studio"]);
    assert.deepEqual(relAG.quotas, []);
    assert.deepEqual(relAG.hotQuotas, []);

    const relUnrelated = computeLineRelation("alpha", "zeta", resources);
    assert.deepEqual(relUnrelated.devices, []);
    assert.deepEqual(relUnrelated.quotas, []);

    const dom = installFakeDom(["line-rail", "line-rail-popover"]);
    try {
      const railEl = dom.el("line-rail");
      const popEl = dom.el("line-rail-popover");
      const hues = ["sky", "emerald", "violet", "gold", "coral", "slate"] as const;
      const lines = Array.from({ length: 12 }, (_, idx) => ({
        line: idx === 0 ? "alpha" : idx === 1 ? "beta" : `line-${idx}`,
        ...(idx === 5
          ? { displayName: "Very Long Production Pipeline Line Name That Must Fade" }
          : {}),
        hueKey: hues[idx % hues.length] ?? "sky",
        seatCount: idx + 1,
        workingCount: idx % 2,
        failedCount: idx === 7 ? 1 : 0,
        blockedCount: idx === 9 ? 1 : 0,
        waitCount: 0,
        team: false,
      }));
      let selected: string | null = null;
      let backed = false;
      const hovers: Array<{ ln: string | null; devs: string[]; quotas: string[] }> = [];
      renderLineRail({
        doc: dom.doc as never,
        railEl: railEl as never,
        popoverEl: popEl as never,
        currentLine: "alpha",
        lines,
        resources,
        expandedAll: false,
        animateBus: false,
        onToggleExpandedAll: () => {},
        onSelectLine: (ln) => {
          selected = ln;
        },
        onBackToAllLines: () => {
          backed = true;
        },
        onHoverLine: (ln, devs, quotas) => {
          hovers.push({ ln, devs, quotas });
        },
      });

      const clsOf = (n: FakeEl) => n.getAttribute("class") ?? n.className;
      assert.equal(railEl.hidden, false);
      const drawer = dom.findAll(railEl, (n) => clsOf(n) === "lr-drawer")[0];
      const scrollZone = dom.findAll(railEl, (n) => clsOf(n).includes("lr-scroll-zone"))[0];
      const bubblesSvg = dom.findAll(railEl, (n) => clsOf(n).includes("lr-bubbles-svg"))[0];
      assert.ok(drawer !== undefined, "expected frosted glass drawer container");
      assert.ok(scrollZone !== undefined, "expected scrollable sphere stage");
      assert.ok(bubblesSvg !== undefined, "expected unified SVG soft-body sphere layer");

      const bubbleEls = dom.findAll(bubblesSvg, (n) => clsOf(n).includes("lr-item"));
      assert.equal(bubbleEls.length, 12, "renders all 12 lines inside the soft-body sphere stage");
      assert.equal(bubbleEls[0]?.getAttribute("data-rail-line"), "alpha");
      assert.equal(bubbleEls[1]?.getAttribute("data-rail-line"), "beta");

      const currentBubble = bubbleEls.find((n) => n.getAttribute("data-rail-line") === "alpha");
      assert.ok(currentBubble !== undefined && clsOf(currentBubble).includes("is-current"));
      const failedBubble = bubbleEls.find((n) => n.getAttribute("data-rail-line") === "line-7");
      assert.ok(failedBubble !== undefined && clsOf(failedBubble).includes("has-fail"));
      const blockedBubble = bubbleEls.find((n) => n.getAttribute("data-rail-line") === "line-9");
      assert.ok(blockedBubble !== undefined && clsOf(blockedBubble).includes("has-warn"));

      // Hovering a sibling line surfaces shared device and quota resources
      const betaBtn = bubbleEls.find((n) => n.getAttribute("data-rail-line") === "beta");
      assert.ok(betaBtn !== undefined);
      await betaBtn.dispatch("pointerenter");
      assert.deepEqual(hovers.at(-1), { ln: "beta", devs: ["mac-studio"], quotas: ["work"] });
      await betaBtn.dispatch("pointerleave");
      assert.deepEqual(hovers.at(-1), { ln: null, devs: [], quotas: [] });

      // Clicking a sibling line selects it; clicking All-lines header exits to cosmos
      await betaBtn.dispatch("click");
      assert.equal(selected, "beta");

      const allBtn = dom.findAll(railEl, (n) => clsOf(n) === "lr-all-btn")[0];
      assert.ok(allBtn !== undefined);
      await allBtn.dispatch("click");
      assert.equal(backed, true);

      // resetRailPeek cleanly drops peek hover state
      railEl.classList.add("is-peek");
      resetRailPeek(railEl as never);
      assert.equal(railEl.classList.contains("is-peek"), false);
    } finally {
      dom.restore();
    }
  });

  it("falls back cleanly without WAAPI and cleans up animated plane transitions", () => {
    const dom = installFakeDom([
      "canvas-stage",
      "territory-viewport",
      "constellation-view",
      "spatial-flight-layer",
      "rail-scan-beam",
      "territory-graph",
    ]);
    try {
      const stopFlight = playSpatialOrbFlight({
        doc: dom.doc as never,
        flightLayerEl: dom.el("spatial-flight-layer") as never,
        scanBeamEl: dom.el("rail-scan-beam") as never,
        railEl: null,
        constViewEl: dom.el("constellation-view") as never,
        viewportEl: dom.el("territory-viewport") as never,
        toConstellation: false,
        activeLine: "alpha",
        fromOrbs: new Map(),
        toOrbs: new Map(),
      });
      assert.equal(typeof stopFlight, "function");
      stopFlight();

      assert.doesNotThrow(() =>
        playPoolFlipAnimation({
          doc: dom.doc as never,
          graphHost: dom.el("territory-graph") as never,
          flightLayerEl: dom.el("spatial-flight-layer") as never,
          before: { enclosures: new Map(), pools: new Map(), seats: new Map(), scale: 1 },
          poolKey: "dev:worker",
          isExpanding: true,
        }),
      );

      // Non-animated fallback flips visibility immediately
      const stopPlane = transitionCanvasModePlane({
        stageEl: dom.el("canvas-stage") as never,
        viewportEl: dom.el("territory-viewport") as never,
        constViewEl: dom.el("constellation-view") as never,
        toConstellation: true,
        animate: false,
      });
      assert.equal(dom.el("constellation-view").hidden, false);
      assert.equal(dom.el("territory-viewport").hidden, true);
      stopPlane();

      // Animated path wires WAAPI origin and clears inline styles upon finish/cancel
      const stageEl = dom.el("canvas-stage");
      const vpEl = dom.el("territory-viewport");
      const constEl = dom.el("constellation-view");
      stageEl.rect = { left: 100, top: 50, right: 1100, bottom: 850, width: 1000, height: 800 };
      let cancelled = 0;
      const attachAnim = (node: FakeEl) => {
        const running: Array<{ cancel: () => void }> = [];
        node.getAnimations = () => [...running];
        node.animate = () => {
          const handle = {
            onfinish: null as (() => void) | null,
            cancel: () => {
              cancelled += 1;
            },
          };
          running.push(handle);
          return handle;
        };
      };
      attachAnim(vpEl);
      attachAnim(constEl);

      const finishAnim = transitionCanvasModePlane({
        stageEl: stageEl as never,
        viewportEl: vpEl as never,
        constViewEl: constEl as never,
        toConstellation: false,
        animate: true,
        originPoint: { x: 420, y: 270 },
      });
      assert.equal(vpEl.hidden, false);
      assert.equal(constEl.hidden, true);
      assert.equal(vpEl.style["transformOrigin"], "320px 220px");
      finishAnim();
      assert.equal(vpEl.style["transformOrigin"], "");
      assert.ok(cancelled >= 1, "expected running WAAPI animation to be cancelled on settle");

      vpEl.classList.add("is-canvas-zoom-ghost");
      clearCanvasPlaneAnimations(vpEl as never);
      assert.equal(vpEl.classList.contains("is-canvas-zoom-ghost"), false);
    } finally {
      dom.restore();
    }
  });

  it("fitToView measures collapsed .lr-drawer width without shifting wide centered boards off-center", () => {
    const dom = installFakeDom([
      "territory-viewport",
      "territory-world",
      "constellation-view",
      "marquee-box",
      "line-rail",
    ]);
    try {
      const vpEl = dom.el("territory-viewport");
      const worldEl = dom.el("territory-world");
      const constEl = dom.el("constellation-view");
      const marqueeEl = dom.el("marquee-box");
      const railEl = dom.el("line-rail");

      const drawerEl = dom.makeEl("div");
      drawerEl.setAttribute("class", "lr-drawer");
      drawerEl.rect = { left: 0, top: 54, right: 56, bottom: 800, width: 56, height: 746 };
      railEl.appendChild(drawerEl);

      const svg = dom.makeEl("svg");
      svg.setAttribute("width", "820");
      svg.setAttribute("height", "380");
      worldEl.appendChild(svg);

      const cam = initCanvasPanZoom(
        vpEl as never,
        worldEl as never,
        constEl as never,
        marqueeEl as never,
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

      // Wide viewport (1440px): centered 820px SVG clears 56+16=72px rail easily -> tx stays 0
      vpEl.rect = { left: 0, top: 0, right: 1440, bottom: 800, width: 1440, height: 800 };
      cam.fitToView({}, false);
      assert.equal(cam.getCamera().tx, 0, "wide board stays dead-centered when clearing rail");

      // Constrained viewport (920px): centered SVG would overlap rail -> shifts right past drawer
      vpEl.rect = { left: 0, top: 0, right: 920, bottom: 800, width: 920, height: 800 };
      cam.fitToView({}, false);
      assert.ok(
        cam.getCamera().tx > 0,
        `narrow viewport should shift right past left rail (got tx=${cam.getCamera().tx})`,
      );
    } finally {
      dom.restore();
    }
  });
});
