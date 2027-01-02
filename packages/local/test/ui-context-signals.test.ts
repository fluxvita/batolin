import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createOverlayController } from "../src/ui/page/overlay.js";
import { renderTerritoryCanvas } from "../src/ui/page/overview.js";

type FakeEl = {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  placeholder: string;
  title: string;
  type: string;
  hidden: boolean;
  disabled: boolean;
  scrollTop: number;
  clientWidth: number;
  offsetWidth: number;
  offsetHeight: number;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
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
  firstElementChild: FakeEl | null;
  lastElementChild: FakeEl | null;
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
  contains: (other: FakeEl | null) => boolean;
  focus: () => void;
  blur: () => void;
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
  const prevHtmlEl = (globalThis as Record<string, unknown>)["HTMLElement"];
  const prevBtnEl = (globalThis as Record<string, unknown>)["HTMLButtonElement"];
  const prevRaf = (globalThis as Record<string, unknown>)["requestAnimationFrame"];
  const prevCaf = (globalThis as Record<string, unknown>)["cancelAnimationFrame"];
  const byId = new Map<string, FakeEl>();

  const findAll = (root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl[] => {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      if (pred(n)) out.push(n);
      for (const ch of n.children) walk(ch);
    };
    walk(root);
    return out;
  };

  const makeEl = (tag: string, id = ""): FakeEl => {
    const set = new Set<string>();
    const styleObj = {} as Record<string, string> & {
      setProperty: (k: string, v: string) => void;
      removeProperty: (k: string) => void;
    };
    Object.defineProperty(styleObj, "setProperty", {
      enumerable: false,
      configurable: true,
      writable: true,
      value(this: Record<string, string>, k: string, v: string) {
        this[k] = v;
      },
    });
    Object.defineProperty(styleObj, "removeProperty", {
      enumerable: false,
      configurable: true,
      writable: true,
      value(this: Record<string, string>, k: string) {
        delete this[k];
      },
    });
    const syncClasses = (raw: string) => {
      set.clear();
      for (const c of raw.split(/\s+/).filter(Boolean)) set.add(c);
    };
    const registerIds = (n: FakeEl) => {
      if (n.id !== "") byId.set(n.id, n);
      for (const ch of n.children) registerIds(ch);
    };
    let classVal = "";
    let idVal = id;
    const node: FakeEl = {
      tag,
      get id() {
        return idVal;
      },
      set id(v: string) {
        idVal = v;
        if (v !== "") byId.set(v, node);
      },
      get className() {
        return classVal;
      },
      set className(v: string) {
        classVal = String(v);
        syncClasses(classVal);
      },
      textContent: "",
      value: "",
      placeholder: "",
      title: "",
      type: "",
      hidden: false,
      disabled: false,
      scrollTop: 0,
      clientWidth: 1000,
      offsetWidth: 200,
      offsetHeight: 48,
      dataset: {},
      attrs: {},
      style: styleObj,
      children: [],
      get childNodes() {
        return node.children;
      },
      listeners: {},
      classList: {
        set,
        add: (...cs) => {
          for (const c of cs) set.add(c);
          classVal = [...set].join(" ");
        },
        remove: (...cs) => {
          for (const c of cs) set.delete(c);
          classVal = [...set].join(" ");
        },
        contains: (c) => set.has(c) || (node.attrs["class"] ?? classVal).split(/\s+/).includes(c),
        toggle: (c, force) => {
          const on = force === undefined ? !set.has(c) : force;
          if (on) set.add(c);
          else set.delete(c);
          classVal = [...set].join(" ");
        },
      },
      parentNode: null,
      get parentElement() {
        return node.parentNode;
      },
      get firstChild() {
        return node.children[0] ?? null;
      },
      get firstElementChild() {
        return node.children.find((c) => c.tag !== "#text") ?? null;
      },
      get lastElementChild() {
        for (let i = node.children.length - 1; i >= 0; i--) {
          const ch = node.children[i];
          if (ch !== undefined && ch.tag !== "#text") return ch;
        }
        return null;
      },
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
          registerIds(n);
        }
      },
      appendChild: (n) => {
        n.parentNode = node;
        node.children.push(n);
        registerIds(n);
        return n;
      },
      replaceChildren: (...ns) => {
        for (const prev of node.children) prev.parentNode = null;
        node.children = [];
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
          registerIds(n);
        }
      },
      remove: () => {
        if (node.parentNode === null) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      contains: (other) => {
        let cur: FakeEl | null = other;
        while (cur !== null) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      focus: () => {},
      blur: () => {},
      setAttribute: (k, v) => {
        node.attrs[k] = String(v);
        if (k === "id") node.id = String(v);
        if (k === "class") node.className = String(v);
      },
      getAttribute: (k) =>
        k === "class" ? (node.attrs["class"] ?? classVal) : (node.attrs[k] ?? null),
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
      querySelector: (sel) => node.querySelectorAll(sel)[0] ?? null,
      querySelectorAll: (sel) => {
        if (sel === "svg") return findAll(node, (n) => n.tag === "svg");
        if (sel.startsWith(".")) {
          const classes = sel.slice(1).split(".").filter(Boolean);
          return findAll(node, (n) => classes.every((c) => n.classList.contains(c)));
        }
        return [];
      },
      dispatch: async (ev, payload = {}) => {
        const event = {
          preventDefault: () => {},
          stopPropagation: () => {},
          target: node,
          clientX: 120,
          clientY: 80,
          ...payload,
        };
        for (const fn of node.listeners[ev] ?? []) {
          await fn(event);
        }
      },
    };
    if (id !== "") byId.set(id, node);
    return node;
  };

  for (const id of ids) byId.set(id, makeEl("div", id));
  const documentElement = makeEl("html");
  const body = makeEl("body");

  const doc = {
    documentElement,
    body,
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (text: string) => {
      const n = makeEl("#text");
      n.textContent = text;
      return n;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (sel: string): FakeEl | null => body.querySelector(sel),
    querySelectorAll: (sel: string): FakeEl[] => body.querySelectorAll(sel),
    addEventListener: () => {},
  };

  const win = {
    name: "",
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout: () => 0,
    clearTimeout: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  (globalThis as Record<string, unknown>)["document"] = doc;
  (globalThis as Record<string, unknown>)["window"] = win;
  (globalThis as Record<string, unknown>)["HTMLElement"] = class {};
  (globalThis as Record<string, unknown>)["HTMLButtonElement"] = class {};
  (globalThis as Record<string, unknown>)["requestAnimationFrame"] = () => 0;
  (globalThis as Record<string, unknown>)["cancelAnimationFrame"] = () => {};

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
      else (globalThis as Record<string, unknown>)["document"] = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>)["window"];
      else (globalThis as Record<string, unknown>)["window"] = prevWin;
      if (prevHtmlEl === undefined) delete (globalThis as Record<string, unknown>)["HTMLElement"];
      else (globalThis as Record<string, unknown>)["HTMLElement"] = prevHtmlEl;
      if (prevBtnEl === undefined)
        delete (globalThis as Record<string, unknown>)["HTMLButtonElement"];
      else (globalThis as Record<string, unknown>)["HTMLButtonElement"] = prevBtnEl;
      if (prevRaf === undefined)
        delete (globalThis as Record<string, unknown>)["requestAnimationFrame"];
      else (globalThis as Record<string, unknown>)["requestAnimationFrame"] = prevRaf;
      if (prevCaf === undefined)
        delete (globalThis as Record<string, unknown>)["cancelAnimationFrame"];
      else (globalThis as Record<string, unknown>)["cancelAnimationFrame"] = prevCaf;
    },
  };
}

describe("multi-host context signals DOM & overlay cache (#1227, #1231)", () => {
  it("renders numerator-only context tokens on board cards without fabricating a percentage bar and surfaces detailLabel in hover tooltips", async () => {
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
        [
          "hub",
          {
            seat: "hub",
            user: "alice",
            device_name: "my-mac",
            host: "claude-code",
            state: "idle",
            instance: "inst-hub",
            signals: {
              context: {
                state: "known",
                used_percent: 68,
                window_tokens: 200_000,
                used_tokens: 136_000,
                source: "statusline",
                observed_at: "2026-12-31T03:00:00Z",
              },
            },
          },
        ],
        [
          "agy-worker",
          {
            seat: "agy-worker",
            user: "alice",
            device_name: "my-mac",
            host: "antigravity",
            state: "working",
            instance: "inst-agy",
            signals: {
              context: {
                state: "unknown",
                reason: "no_window_size",
                used_tokens: 142_300,
                source: "transcript",
                observed_at: "2026-12-31T03:00:00Z",
              },
            },
          },
        ],
        [
          "unreported",
          {
            seat: "unreported",
            user: "alice",
            device_name: "my-mac",
            host: "opencode",
            state: "idle",
            instance: "inst-oc",
            signals: {
              context: { state: "unknown", reason: "not_read" },
            },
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
        line: "my-fleet",
        rules: { version: 2, star: { hub: "hub" } },
        messages: new Map() as never,
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "my-mac",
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
      const tip = dom.el("canvas-tooltip");
      const nodeOf = (seat: string) => dom.findAll(graph, (n) => n.attrs["data-seat"] === seat)[0];
      const hubNode = nodeOf("hub");
      const agyNode = nodeOf("agy-worker");
      const unrepNode = nodeOf("unreported");
      assert.ok(hubNode !== undefined && agyNode !== undefined && unrepNode !== undefined);

      // Known window renders progress bar + detail attribute
      assert.equal(
        dom.findAll(hubNode, (n) => (n.attrs["class"] ?? "").includes("t-ctx-fill")).length,
        1,
      );
      const hubCtxSub = dom.findAll(hubNode, (n) =>
        (n.attrs["class"] ?? "").includes("t-node-ctx"),
      )[0];
      assert.equal(hubCtxSub?.attrs["data-ctx-detail"], "68% (136k / 200k tok)");

      // Numerator-only seat renders zero progress bars and honest token count
      assert.equal(
        dom.findAll(agyNode, (n) => (n.attrs["class"] ?? "").includes("t-ctx-fill")).length,
        0,
        "numerator-only seat must not render .t-ctx-fill bar",
      );
      assert.equal(
        dom.findAll(agyNode, (n) => (n.attrs["class"] ?? "").includes("t-ctx-track")).length,
        0,
        "numerator-only seat must not render .t-ctx-track",
      );
      const agyTokenSub = dom.findAll(agyNode, (n) =>
        (n.attrs["class"] ?? "").includes("is-tokens"),
      )[0];
      assert.ok(agyTokenSub !== undefined, "numerator-only seat renders .t-node-ctx.is-tokens");
      assert.equal(agyTokenSub.attrs["data-ctx-tokens"], "142300");
      assert.equal(agyTokenSub.textContent, "142k tok");
      const agyAllSubs = dom
        .findAll(agyNode, (n) => (n.attrs["class"] ?? "").includes("t-node-sub"))
        .map((n) => n.textContent);
      assert.ok(
        agyAllSubs.includes("working") && agyAllSubs.includes("142k tok"),
        `card must preserve full state label alongside token count, got: ${JSON.stringify(agyAllSubs)}`,
      );

      // Unreported seat renders plain state only
      assert.equal(
        dom.findAll(unrepNode, (n) => (n.attrs["class"] ?? "").includes("t-node-ctx")).length,
        0,
      );

      // Hover tooltips surface full detailLabel on both known and tokens_only cards
      const tipText = () =>
        dom
          .findAll(tip, () => true)
          .map((n) => n.textContent)
          .join(" ");
      await hubNode.dispatch("mouseenter");
      assert.match(tipText(), /context: 68% \(136k \/ 200k tok\)/);
      await agyNode.dispatch("mouseenter");
      assert.match(tipText(), /context: 142k tok \(window size not reported\)/);
    } finally {
      dom.restore();
    }
  });

  it("preserves owner attribution on shared-line tokens_only cards across wide and constrained layouts without §6.2 text (#1271)", async () => {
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
        [
          "agy-wide",
          {
            seat: "agy-wide",
            user: "lan:alice",
            device_name: "alice-mac",
            host: "antigravity",
            state: "idle",
            instance: "inst-1",
            signals: {
              context: {
                state: "unknown",
                reason: "no_window_size",
                used_tokens: 4_200,
                source: "transcript",
              },
            },
          },
        ],
        [
          "agy-tight",
          {
            seat: "agy-tight",
            user: "lan:alice",
            device_name: "alice-mac",
            host: "antigravity",
            state: "working",
            instance: "inst-2",
            asks: "never",
            signals: {
              context: {
                state: "unknown",
                reason: "no_window_size",
                used_tokens: 142_300,
                source: "transcript",
              },
            },
          },
        ],
        [
          "sam-core",
          {
            seat: "sam-core",
            user: "lan:sam",
            device_name: "sam-mac",
            state: "working",
            instance: "inst-sam",
            signals: {
              context: {
                state: "unknown",
                reason: "no_window_size",
                used_tokens: 99_000,
                source: "transcript",
              },
            },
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
        rules: {
          version: 3,
          open: [
            {
              from: { user: "lan:sam", match: ["sam-core"] },
              to: { match: ["agy-tight"] },
              deliver: "wake",
            },
          ],
        },
        messages: new Map() as never,
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "alice-mac",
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
      const cardText = (seat: string) => {
        const node = dom.findAll(graph, (n) => n.attrs["data-seat"] === seat)[0];
        assert.ok(node !== undefined);
        return dom
          .findAll(node, (n) => n.tag === "text")
          .map((n) => n.textContent)
          .join(" | ");
      };

      const wideText = cardText("agy-wide");
      const tightText = cardText("agy-tight");
      const samText = cardText("sam-core");

      assert.match(wideText, /alice/i, `wide shared card must retain owner name: ${wideText}`);
      assert.match(wideText, /4\.2k tok/, `wide shared card must show token count: ${wideText}`);
      assert.match(
        tightText,
        /alice/i,
        `tight shared card with wide bottom pill must still retain owner name: ${tightText}`,
      );
      assert.match(tightText, /142k tok/, `tight shared card must show token count: ${tightText}`);
      assert.equal(
        samText.includes("§6.2"),
        false,
        `blackbox card must not mention §6.2: ${samText}`,
      );
      assert.equal(
        samText.includes("99k tok"),
        false,
        `blackbox collaborator card must not expose context tokens: ${samText}`,
      );
    } finally {
      dom.restore();
    }
  });

  it("invalidates /overlay render cache when tokens_only used_tokens changes and sets detailLabel title on .ov-ctx-pill", async () => {
    const dom = installFakeDom(["overlay-shell", "proposal-backdrop", "proposal-sheet"]);
    try {
      dom.doc.body.append(dom.el("overlay-shell"));
      const agySeat: Record<string, unknown> = {
        seat: "frontend",
        user: "alice",
        host: "antigravity",
        state: "working",
        instance: "inst-fe",
        signals: {
          context: {
            state: "unknown",
            reason: "no_window_size",
            used_tokens: 48_200,
            source: "transcript",
          },
        },
      };
      const objects = new Map<string, Record<string, unknown>>([["frontend", agySeat]]);
      const page = {
        localDevice: "alice-mac",
        me: "alice",
        quietMode: false,
        snoozedUntil: new Map(),
        archivedAlerts: new Set(),
        primarySeats: new Map(),
        priorityOverrides: new Map(),
        allLines: new Map(),
        decisionHistory: [],
        localRawStatus: { adapters: [] },
      };

      const overlay = createOverlayController({
        page,
        el: (id: string) => dom.el(id) as never,
        isImeComposing: () => false,
        isEditableTarget: () => false,
        fmtSize: (b: number) => `${b} B`,
        extractClipboardFiles: () => [],
        normalizeAttachmentName: (f: File) => f.name,
        ask: async () => ({}),
        hubOfRules: () => null,
        collectAllLineSnapshots: () => [
          { line: "solo-desk", objects, threads: new Map(), rules: { version: 1 } },
        ],
        visibleDecisionInbox: () => ({ proposals: [], joins: [] }),
        openProposalSheet: () => {},
        openJoinSheet: () => {},
        openDecisionSheet: () => {},
        closeProposalSheet: () => {},
        renderProposalSheet: () => {},
        syncOverlaySheetBodyClass: () => {},
        enterSeatAction: async () => {},
        lifecycleSeatAction: async () => {},
        copyText: () => {},
        setQuietMode: () => {},
        snoozeBlocker: () => {},
        unsnoozeAllBlockers: () => {},
        stepDecisionQueue: () => {},
      });

      // Switch to "active" tab so working @frontend renders in #ov-list
      overlay.render(true);
      const activeTab = dom.el("ov-tab-active");
      await activeTab.dispatch("click");

      const firstPill = dom.findAll(dom.el("overlay-shell"), (n) =>
        n.classList.contains("is-tokens"),
      )[0];
      assert.ok(firstPill !== undefined, "initial tokens_only pill renders in overlay active list");
      assert.equal(firstPill.textContent, "48k tok");
      assert.equal(firstPill.title, "48k tok (window size not reported)");

      // Mutate ONLY used_tokens (ctx remains null, state remains working) and run unforced render(false)
      agySeat["signals"] = {
        context: {
          state: "unknown",
          reason: "no_window_size",
          used_tokens: 128_400,
          source: "transcript",
        },
      };
      overlay.render(false);

      const updatedPill = dom.findAll(dom.el("overlay-shell"), (n) =>
        n.classList.contains("is-tokens"),
      )[0];
      assert.ok(updatedPill !== undefined);
      assert.equal(
        updatedPill.textContent,
        "128k tok",
        "overlay listSig must invalidate when tokens_only shortLabel changes",
      );
      assert.equal(updatedPill.title, "128k tok (window size not reported)");
    } finally {
      dom.restore();
    }
  });
});
