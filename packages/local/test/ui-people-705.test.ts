import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canShowSeatConversation } from "../src/ui/page/capabilities.js";
import { isForeignSeat, territoryLayout } from "../src/ui/page/graph.js";
import { createInboxSheetController } from "../src/ui/page/inbox-sheet.js";
import { isElsewhereUnnamed, isSeatHere } from "../src/ui/page/not-delivered.js";
import { createOverlayController, joinBlocker } from "../src/ui/page/overlay.js";
import { renderTerritoryCanvas } from "../src/ui/page/overview.js";
import {
  parseCollaboratorList,
  parseWaitingInvites,
  parseWaitingOpenings,
  renderPeopleOpsPanel,
  safeCliWord,
} from "../src/ui/page/perm-inspector.js";
import { createSeatDrawerController } from "../src/ui/page/seat-drawer.js";
import { normalizeDecisionInbox } from "../src/ui/page/threads.js";
import { renderTriageDock } from "../src/ui/page/triage-dock.js";

type FakeEl = {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  name: string;
  autocomplete: string;
  placeholder: string;
  title: string;
  spellcheck: boolean;
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  open: boolean;
  tabIndex: number;
  scrollTop: number;
  clientWidth: number;
  clientHeight: number;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  readonly childNodes: FakeEl[];
  readonly firstElementChild: FakeEl | null;
  readonly lastElementChild: FakeEl | null;
  listeners: Record<string, ((ev: unknown) => unknown)[]>;
  classList: {
    set: Set<string>;
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  parentNode: FakeEl | null;
  parentElement: FakeEl | null;
  style: Record<string, string>;
  appendChild: (n: FakeEl) => FakeEl;
  insertBefore: (n: FakeEl, ref: FakeEl | null) => FakeEl;
  append: (...ns: FakeEl[]) => void;
  prepend: (...ns: FakeEl[]) => void;
  replaceChildren: (...ns: FakeEl[]) => void;
  remove: () => void;
  addEventListener: (ev: string, fn: (e: unknown) => unknown) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  focus: () => void;
  blur: () => void;
  contains: (other: FakeEl | null) => boolean;
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
  getBoundingClientRect: () => { width: number; height: number; top: number; left: number };
  dispatch: (ev: string) => Promise<void>;
};

function installFakeDom(ids: string[]) {
  const byId = new Map<string, FakeEl>();
  const makeEl = (tag: string, id = ""): FakeEl => {
    const set = new Set<string>();
    let cls = "";
    const syncCls = () => {
      cls = [...set].join(" ");
    };
    const node: FakeEl = {
      tag,
      id,
      get className() {
        return cls;
      },
      set className(v: string) {
        cls = v;
        set.clear();
        for (const tok of v.split(/\s+/)) {
          if (tok !== "") set.add(tok);
        }
      },
      textContent: "",
      value: "",
      type: "",
      name: "",
      autocomplete: "",
      placeholder: "",
      title: "",
      spellcheck: false,
      hidden: false,
      disabled: false,
      checked: false,
      open: false,
      tabIndex: 0,
      scrollTop: 0,
      clientWidth: 1120,
      clientHeight: 720,
      dataset: {},
      attrs: {},
      style: {},
      children: [],
      get childNodes() {
        return node.children;
      },
      get firstElementChild() {
        return node.children.find((c) => c.tag !== "#text") ?? null;
      },
      get lastElementChild() {
        for (let i = node.children.length - 1; i >= 0; i--) {
          const c = node.children[i];
          if (c !== undefined && c.tag !== "#text") return c;
        }
        return null;
      },
      listeners: {},
      classList: {
        set,
        add: (...cs) => {
          for (const c of cs) if (c !== "") set.add(c);
          syncCls();
        },
        remove: (...cs) => {
          for (const c of cs) set.delete(c);
          syncCls();
        },
        contains: (c) => set.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !set.has(c) : force;
          if (on) set.add(c);
          else set.delete(c);
          syncCls();
        },
      },
      parentNode: null,
      parentElement: null,
      appendChild: (n) => {
        if (n.parentNode !== null) n.remove();
        n.parentNode = node;
        n.parentElement = node;
        node.children.push(n);
        return n;
      },
      insertBefore: (n, ref) => {
        if (n.parentNode !== null) n.remove();
        n.parentNode = node;
        n.parentElement = node;
        const idx = ref === null ? -1 : node.children.indexOf(ref);
        if (idx >= 0) node.children.splice(idx, 0, n);
        else node.children.push(n);
        return n;
      },
      append: (...ns) => {
        for (const n of ns) {
          n.parentNode = node;
          n.parentElement = node;
          node.children.push(n);
        }
      },
      prepend: (...ns) => {
        for (const n of ns) {
          n.parentNode = node;
          n.parentElement = node;
        }
        node.children.unshift(...ns);
      },
      replaceChildren: (...ns) => {
        for (const c of node.children) {
          c.parentNode = null;
          c.parentElement = null;
        }
        node.children = [];
        for (const n of ns) {
          n.parentNode = node;
          n.parentElement = node;
          node.children.push(n);
        }
      },
      remove: () => {
        if (node.parentNode !== null) {
          const idx = node.parentNode.children.indexOf(node);
          if (idx >= 0) node.parentNode.children.splice(idx, 1);
          node.parentNode = null;
          node.parentElement = null;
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
      focus: () => {},
      blur: () => {},
      contains: (other) => {
        if (other === null) return false;
        if (other === node) return true;
        return node.children.some((c) => c.contains(other));
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ width: 1120, height: 720, top: 0, left: 0 }),
      dispatch: async (ev) => {
        for (const fn of node.listeners[ev] ?? []) {
          await fn({ preventDefault: () => {}, stopPropagation: () => {} });
        }
      },
    };
    return node;
  };

  for (const id of ids) byId.set(id, makeEl("div", id));

  const findById = (root: FakeEl, target: string): FakeEl | null => {
    if (root.id === target) return root;
    for (const c of root.children) {
      const hit = findById(c, target);
      if (hit !== null) return hit;
    }
    return null;
  };

  const doc = {
    documentElement: makeEl("html"),
    body: makeEl("body"),
    activeElement: null as FakeEl | null,
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (text: string) => {
      const n = makeEl("#text");
      n.textContent = text;
      return n;
    },
    getElementById: (id: string) => {
      const direct = byId.get(id);
      if (direct !== undefined) return direct;
      for (const root of byId.values()) {
        const hit = findById(root, id);
        if (hit !== null) return hit;
      }
      return null;
    },
  };

  const g = globalThis as unknown as Record<string, unknown>;
  const prevDoc = g["document"];
  const prevWin = g["window"];
  const prevRaf = g["requestAnimationFrame"];
  const prevCaf = g["cancelAnimationFrame"];
  const prevHtmlEl = g["HTMLElement"];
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
  g["HTMLElement"] = class {};

  const findAll = (root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl[] => {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      if (pred(n)) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(root);
    return out;
  };

  const textOf = (root: FakeEl): string => {
    if (root.children.length === 0) return root.textContent;
    return `${root.textContent}${root.children.map(textOf).join("")}`;
  };

  return {
    doc,
    el: (id: string) => {
      const hit = doc.getElementById(id);
      if (hit === null) throw new Error(`missing fake element #${id}`);
      return hit;
    },
    findAll,
    textOf,
    restore: () => {
      if (prevDoc === undefined) delete g["document"];
      else g["document"] = prevDoc;
      if (prevWin === undefined) delete g["window"];
      else g["window"] = prevWin;
      if (prevRaf === undefined) delete g["requestAnimationFrame"];
      else g["requestAnimationFrame"] = prevRaf;
      if (prevCaf === undefined) delete g["cancelAnimationFrame"];
      else g["cancelAnimationFrame"] = prevCaf;
      if (prevHtmlEl === undefined) delete g["HTMLElement"];
      else g["HTMLElement"] = prevHtmlEl;
    },
  };
}

describe("batolin ui: #705 people, collaborators, waiting computers, and invitations", () => {
  it("parses collaborator.list with §6.2 client-side filtering and strict CLI token validation", () => {
    assert.equal(safeCliWord("team-line_1"), "team-line_1");
    assert.equal(safeCliWord(""), null);
    assert.equal(safeCliWord("--flag"), null);
    assert.equal(safeCliWord("-n"), null);
    assert.equal(safeCliWord("bad line"), null);
    assert.equal(safeCliWord("bad;rm"), null);
    assert.equal(safeCliWord("<img src=x>"), null);

    assert.equal(parseCollaboratorList(null), null);
    assert.equal(parseCollaboratorList({ line: "" }), null);
    assert.equal(parseCollaboratorList({ line: "team-line" }), null);
    assert.equal(
      parseCollaboratorList({ line: "team-line", view: "guest", collaborators: [] }),
      null,
    );

    const ownerParsed = parseCollaboratorList({
      line: "team-line",
      view: "owner",
      owner: "lan:alice",
      self: "lan:alice",
      collaborators: [
        { user: "lan:sam", name: "Sam", prefix: "sam-" },
        { user: "lan:mick", name: "Mick", prefix: "mick-" },
      ],
      stale: false,
    });
    assert.deepEqual(ownerParsed, {
      line: "team-line",
      view: "owner",
      owner: "lan:alice",
      self: "lan:alice",
      collaborators: [
        { user: "lan:sam", name: "Sam", prefix: "sam-" },
        { user: "lan:mick", name: "Mick", prefix: "mick-" },
      ],
      stale: false,
    });

    // §6.2 defense-in-depth: collaborator view never keeps any collaborator entry other than `self`.
    const collabParsed = parseCollaboratorList({
      line: "team-line",
      view: "collaborator",
      owner: "lan:alice",
      self: "lan:mick",
      collaborators: [
        { user: "lan:sam", name: "Sam", prefix: "sam-" },
        { user: "lan:mick", name: "Mick", prefix: "mick-" },
      ],
      stale: true,
    });
    assert.deepEqual(collabParsed, {
      line: "team-line",
      view: "collaborator",
      owner: "lan:alice",
      self: "lan:mick",
      collaborators: [{ user: "lan:mick", name: "Mick", prefix: "mick-" }],
      stale: true,
    });
  });

  it("renders 0-seat collaborators and 'their computers are not shown to you' on Board for owner, while enforcing §6.2 zero-leak for collaborator view", () => {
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
      const ownerObjs = new Map<string, Record<string, unknown>>([
        ["pm", { seat: "pm", user: "lan:alice", state: "working", instance: "i1" }],
        [
          "sam-core",
          {
            seat: "sam-core",
            user: "lan:sam",
            device_name: null,
            remote_reason: null,
            state: "idle",
            instance: "i2",
          },
        ],
      ]);
      const ownerCollab = parseCollaboratorList({
        line: "team-line",
        view: "owner",
        owner: "lan:alice",
        self: "lan:alice",
        collaborators: [
          { user: "lan:sam", name: "Sam", prefix: "sam-" },
          { user: "lan:mick", name: "Mick", prefix: "mick-" },
        ],
        stale: false,
      });

      const lay3 = renderTerritoryCanvas({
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
        objects: ownerObjs,
        line: "team-line",
        lineRole: "owner",
        rules: { version: 3, star: { hub: "pm" } },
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
        collaborators: ownerCollab,
        renderRev: "r-705-owner-3p",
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

      assert.equal(lay3.team, true);
      assert.equal(lay3.dividerRays.length, 3, "alice + sam + 0-seat mick form 3 sectors");
      assert.equal(lay3.noSeatCards.length, 1);
      assert.equal(lay3.noSeatCards[0]?.user, "lan:mick");

      const graph = dom.el("territory-graph");
      const fops = dom.findAll(graph, (n) => typeof n.attrs["data-foreign-operator"] === "string");
      assert.deepEqual(fops.map((n) => n.attrs["data-foreign-operator"]).sort(), [
        "lan:mick",
        "lan:sam",
      ]);
      for (const fop of fops) {
        const privacyEls = dom.findAll(fop, (n) => n.attrs["class"] === "t-fop-privacy");
        assert.equal(privacyEls.length, 1);
        assert.equal(privacyEls[0]?.textContent, "their computers are not shown to you");
      }
      const mickFop = fops.find((n) => n.attrs["data-foreign-operator"] === "lan:mick");
      assert.ok(mickFop !== undefined);
      const mickPersonEls = dom.findAll(mickFop, (n) => n.attrs["class"] === "t-fop-person");
      assert.equal(mickPersonEls[0]?.textContent, "Mick");

      const noSeatCards = dom.findAll(
        graph,
        (n) => typeof n.attrs["data-no-seat-user"] === "string",
      );
      assert.equal(noSeatCards.length, 1);
      assert.equal(noSeatCards[0]?.attrs["data-no-seat-user"], "lan:mick");
      const noSeatText = dom
        .findAll(noSeatCards[0] as FakeEl, () => true)
        .map((n) => n.textContent)
        .join(" | ");
      assert.match(noSeatText, /takes part, with no seat yet/);
      assert.match(noSeatText, /a session of theirs is still to join/);
      assert.match(noSeatText, /mick-\*/);

      // 2-person board where the only collaborator has 0 seats yet
      const lay2 = territoryLayout({
        objects: [{ seat: "pm", user: "lan:alice", state: "idle", instance: "i1" }],
        rules: { version: 3 },
        localDevice: "alice-mac",
        me: "lan:alice",
        width: 1120,
        collaborators: parseCollaboratorList({
          line: "pair-line",
          view: "owner",
          owner: "lan:alice",
          self: "lan:alice",
          collaborators: [{ user: "lan:mick", name: "Mick", prefix: "mick-" }],
          stale: false,
        }),
      });
      assert.equal(lay2.team, true);
      assert.ok(lay2.divider !== null);
      assert.equal(lay2.noSeatCards.length, 1);
      assert.equal(lay2.noSeatCards[0]?.statusLine, "takes part, with no seat yet");

      // §6.2 Collaborator view: sees ONLY line owner (`lan:alice`) and own seat (`mick-dev`),
      // NEVER seeing or counting `lan:sam` even when owner opened 0 seats to Mick.
      const mickObjs = new Map<string, Record<string, unknown>>([
        ["mick-dev", { seat: "mick-dev", user: "lan:mick", state: "working", instance: "m1" }],
      ]);
      const collabViewInfo = parseCollaboratorList({
        line: "team-line",
        view: "collaborator",
        owner: "lan:alice",
        self: "lan:mick",
        collaborators: [
          { user: "lan:sam", name: "Sam", prefix: "sam-" },
          { user: "lan:mick", name: "Mick", prefix: "mick-" },
        ],
        stale: false,
      });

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
        objects: mickObjs,
        line: "team-line",
        lineRole: "collaborator",
        rules: { version: 3 },
        messages: new Map() as never,
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "mick-laptop",
        me: "lan:mick",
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
        collaborators: collabViewInfo,
        renderRev: "r-705-collab-view",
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

      const collabSvgDump = dom
        .findAll(graph, () => true)
        .map((n) => `${n.textContent} ${JSON.stringify(n.attrs)}`)
        .join(" ");
      assert.match(collabSvgDump, /line owner · their computers are not shown to you/);
      assert.match(collabSvgDump, /no seats opened to you now/);
      assert.equal(/sam/i.test(collabSvgDump), false, "§6.2 must never leak other collaborators");

      // Badges count `me` even when `me` has 0 seats on a shared line, using neutral "people" copy.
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
        objects: new Map([
          [
            "alice-hub",
            {
              seat: "alice-hub",
              user: "lan:alice",
              device_name: null,
              remote_reason: null,
              state: "idle",
              instance: "a1",
            },
          ],
        ]),
        line: "team-line",
        lineRole: "collaborator",
        rules: { version: 3 },
        messages: new Map() as never,
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "mick-laptop",
        me: "operator",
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
        collaborators: collabViewInfo,
        renderRev: "r-705-zero-own-seats",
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
      const badgeChips = dom.findAll(dom.el("line-badges"), (n) => n.tag === "span");
      const peopleChip = badgeChips.find((n) => n.title.includes("people"));
      assert.ok(peopleChip !== undefined);
      assert.equal(peopleChip.title, "2 people (isolated + open gates)");
      assert.equal(dom.textOf(peopleChip), "2");

      // Named second computer with explicit owner stays own enclosure even when opts.me is "operator".
      const soloMultiDevLay = territoryLayout({
        objects: [
          { seat: "lead", user: "lan:alice", state: "working", instance: "i1" },
          {
            seat: "crawler",
            user: "lan:alice",
            device_name: "linux-box",
            remote_reason: "offline",
            state: "unknown",
            instance: "i2",
          },
        ],
        rules: { version: 2, star: { hub: "lead" } },
        localDevice: "alice-mac",
        me: "operator",
        width: 1120,
      });
      assert.equal(soloMultiDevLay.team, false);
      assert.equal(soloMultiDevLay.foreignOperators.length, 0);
      assert.ok(soloMultiDevLay.enclosures.some((e) => e.name === "linux-box"));
    } finally {
      dom.restore();
    }
  });

  it("treats unknown-owner or unnamed off-computer seats with device_name: null as foreign and locks Seat Drawer mutations", async () => {
    assert.equal(
      isForeignSeat(
        {
          seat: "unnamed-null-user-off",
          user: null,
          device_name: null,
          remote_reason: "offline",
          instance: "i9",
        },
        "lan:alice",
        "alice-mac",
      ),
      true,
      "user: null + device_name: null with offline reason must still be foreign",
    );
    assert.equal(
      isForeignSeat(
        {
          seat: "unnamed-no-reason",
          device_name: null,
          instance: "i10",
        },
        "lan:alice",
        "alice-mac",
      ),
      true,
      "omitted user with explicit device_name: null and no remote_reason is off this computer -> foreign",
    );
    assert.equal(
      isForeignSeat(
        {
          seat: "own-sleeping-linux",
          user: "lan:alice",
          device_name: "linux-box",
          remote_reason: "offline",
          instance: "i8",
        },
        "lan:alice",
        "alice-mac",
      ),
      false,
      "named second device stays own",
    );

    const dom = installFakeDom([
      "seat-drawer",
      "drawer-backdrop",
      "drawer-host-ic",
      "drawer-seat-name",
      "drawer-seat-state",
      "drawer-seat-sub",
      "drawer-actions",
      "drawer-describe-sec",
      "drawer-health-sec",
      "drawer-question-sec",
      "drawer-bg-sec",
      "drawer-steps-sec",
      "drawer-steps",
      "drawer-result-sec",
      "drawer-detail",
      "drawer-ephemeral-sec",
      "drawer-queue",
      "drawer-queue-cnt",
      "drawer-compose-input",
      "drawer-compose-send",
      "drawer-compose-attach",
      "drawer-compose-also",
      "drawer-compose-now",
      "drawer-compose-turn",
      "drawer-compose-warn",
      "drawer-compose-perm-note",
      "drawer-compose-now-note",
      "drawer-compose-hint",
      "drawer-sent-list",
      "drawer-tx-notice",
      "drawer-tx-list",
      "drawer-tx-badge",
      "drawer-tx-scope",
      "drawer-tab-overview",
      "drawer-tab-transcript",
      "drawer-overview-pane",
      "drawer-transcript-pane",
      "drawer-tx-jump",
      "drawer-decision",
      "drawer-composer",
      "drawer-compose-status",
      "drawer-compose-chips",
      "drawer-compose-popover",
      "drawer-compose-reply-note",
      "drawer-compose-cannot-note",
      "drawer-compose-limit-note",
      "drawer-compose-now-opt",
      "drawer-compose-turn-opt",
      "drawer-compose-attach-in",
    ]);
    try {
      const objs = new Map<string, Record<string, unknown>>([
        ["alice-dev", { seat: "alice-dev", user: "lan:alice", state: "idle", instance: "i1" }],
        [
          "unnamed-remote-off",
          {
            seat: "unnamed-remote-off",
            user: null,
            device_name: null,
            remote_reason: "offline",
            state: "stopped",
            instance: null,
          },
        ],
        [
          "own-unnamed-dev",
          {
            seat: "own-unnamed-dev",
            user: "lan:alice",
            device_name: null,
            state: "idle",
            instance: "i5",
          },
        ],
      ]);
      const ownUnnamedObj = objs.get("own-unnamed-dev");
      assert.equal(isSeatHere(ownUnnamedObj, "alice-mac"), false);
      assert.equal(isElsewhereUnnamed(ownUnnamedObj), true);
      assert.equal(
        canShowSeatConversation(ownUnnamedObj, { me: "lan:alice", localDevice: "alice-mac" }),
        false,
      );
      const pageState: Record<string, unknown> = {
        connected: true,
        line: "team-line",
        current: "team-line",
        me: "lan:alice",
        localDevice: "alice-mac",
        sessionListSupported: true,
        queueSeat: null,
        queueLine: null,
        queueTickets: { begin: () => 1, current: () => true },
        drawerTab: "overview",
        status: { objects: objs },
        allLines: new Map([
          ["team-line", { objects: objs, threads: new Map(), rules: { version: 3 } }],
        ]),
        cannotAnswerByLine: new Map(),
        rejectedMessages: new Map(),
        handedMessages: new Map(),
        threads: new Map(),
        messages: new Map(),
        rules: { version: 3 },
        transcriptId: null,
        transcriptSeat: null,
        transcriptEntries: [],
        transcriptError: null,
        transcriptFilter: "chat",
        nextId: 1,
        triageOpen: false,
        capabilities: { supportsApiV1: true },
        adapters: [],
        sendingUnavailableReason: null,
      };
      const drawerCtrl = createSeatDrawerController({
        page: pageState as never,
        el: (id: string) => dom.el(id) as never,
        ask: (async () => ({ ok: true, result: [] })) as never,
        sendWs: () => false,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        copyText: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        draw: () => {},
        openRebindSeatSheet: () => {},
        openRemoveSeatSheet: () => {},
      });
      drawerCtrl.openSeatDrawer("unnamed-remote-off", { line: "team-line" });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(dom.el("drawer-describe-sec").hidden, true);
      const actionLabels = dom
        .findAll(dom.el("drawer-actions"), (n) => n.tag === "button")
        .map((n) => dom.textOf(n));
      for (const forbidden of ["Start", "Stop", "Clear", "Change session", "Remove", "Enter"]) {
        assert.equal(
          actionLabels.some((lbl) => lbl.includes(forbidden)),
          false,
        );
      }
      assert.equal(dom.el("drawer-compose-input").disabled, true);

      // Own seat on another unnamed computer (`device_name: null`, no `remote_reason`) must also
      // withhold local-computer mutations (`Start`/`Stop`/`Clear`/`Change session`/`Remove`).
      drawerCtrl.openSeatDrawer("own-unnamed-dev", { line: "team-line" });
      await new Promise((r) => setTimeout(r, 0));
      const ownUnnamedActions = dom
        .findAll(dom.el("drawer-actions"), (n) => n.tag === "button")
        .map((n) => dom.textOf(n));
      for (const forbidden of ["Start", "Stop", "Clear", "Change session", "Remove", "Enter"]) {
        assert.equal(
          ownUnnamedActions.some((lbl) => lbl.includes(forbidden)),
          false,
        );
      }
      drawerCtrl.closeDrawer();
    } finally {
      dom.restore();
    }
  });

  it("preserves j.admission (including 0069 :own), suppresses Claim as my device, and labels waiting computers in Triage and Overlay", () => {
    const inbox = normalizeDecisionInbox({
      rev: 7,
      proposals: [],
      joins: [
        {
          index: 0,
          device_name: "mick-macbook",
          address: "192.168.1.44",
          created: 1_798_000_000_000,
          rejoin: false,
          admission: { name: "mick", line: "team-line" },
        },
        {
          index: 1,
          device_name: "alice-ipad-pro",
          address: "192.168.1.55",
          created: 1_798_000_010_000,
          rejoin: false,
          admission: { name: ":own" },
        },
        {
          index: 2,
          device_name: "plain-lan-box",
          address: "192.168.1.66",
          created: 1_798_000_020_000,
          rejoin: false,
        },
        {
          index: 3,
          device_name: "minimal-admission-box",
          address: "192.168.1.77",
          created: 1_798_000_030_000,
          rejoin: false,
          admission: {},
        },
      ],
    });

    assert.equal(inbox.joins.length, 4);
    assert.deepEqual(inbox.joins[0]?.admission, {
      kind: "person",
      name: "mick",
      line: "team-line",
    });
    assert.deepEqual(inbox.joins[1]?.admission, {
      kind: "own",
      name: "",
      line: "",
    });
    assert.equal(inbox.joins[2]?.admission, undefined);
    assert.deepEqual(inbox.joins[3]?.admission, {
      kind: "person",
      name: "",
      line: "",
    });

    const b0 = joinBlocker(inbox.joins[0] as never, "P1");
    assert.equal(b0.line, "team-line");
    assert.match(b0.detail, /waiting to be checked in terminal/);

    const dom = installFakeDom([
      "proposal-sheet",
      "proposal-backdrop",
      "triage-dock",
      "needs-pill",
      "overlay-shell",
    ]);
    try {
      const page = {
        activeProposal: null,
        activeJoin: null,
        activeDecision: null,
        decisionCtxExpanded: false,
        capabilities: { supportsPassphrase: true },
      };
      const ctrl = createInboxSheetController({
        page,
        el: dom.el as never,
        ask: (async () => ({ ok: true as const, result: {} })) as never,
        isOverlaySurface: false,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        draw: () => {},
        renderOverlay: () => {},
        refreshInbox: async () => {},
        recordHistory: () => {},
        showReceipt: () => {},
        enterSeatAction: async () => {},
        openSeatDrawer: () => {},
        snoozeBlocker: () => {},
      });

      // 1) Invited person's computer: NO `Claim as my device` button!
      ctrl.openJoinSheet(inbox.joins[0] as never);
      const sheet = dom.el("proposal-sheet");
      const claimBtns0 = dom.findAll(sheet, (n) => n.dataset["joinClaim"] === "1");
      assert.equal(claimBtns0.length, 0, "admission join must never offer Claim as my device");
      const sheetText0 = dom.textOf(sheet);
      assert.match(sheetText0, /Invitation · Waiting to be checked/);
      assert.match(sheetText0, /An invited computer waits to be checked/);
      assert.match(sheetText0, /Invited computer waiting to be checked \(does not take part yet\)/);
      assert.match(sheetText0, /batolin invite admit mick/);
      assert.equal(sheetText0.includes("Claim as my device"), false);
      assert.equal(sheetText0.includes("LAN broadcast"), false);
      const rejectBtn0 = dom.findAll(
        sheet,
        (n) => n.tag === "button" && n.textContent === "Reject join",
      )[0];
      assert.equal(rejectBtn0?.title, "Cancels this waiting invitation request");

      // 2) 0069 `:own` invitation (even with omitted `line`): NO `:own` shown, NO `Claim` button!
      ctrl.openJoinSheet(inbox.joins[1] as never);
      const claimBtns1 = dom.findAll(sheet, (n) => n.dataset["joinClaim"] === "1");
      assert.equal(claimBtns1.length, 0);
      const sheetText1 = dom.textOf(sheet);
      assert.match(sheetText1, /Invitation · Own computer/);
      assert.match(sheetText1, /An invited computer of yours waits to be checked/);
      assert.match(sheetText1, /Own computer waiting to be checked \(not on the line yet\)/);
      assert.match(sheetText1, /batolin invite admit/);
      assert.equal(sheetText1.includes(":own"), false, "raw :own sentinel must never be displayed");

      // 2b) Empty `{}` admission object still fails closed (no `Claim as my device` button).
      ctrl.openJoinSheet(inbox.joins[3] as never);
      assert.equal(dom.findAll(sheet, (n) => n.dataset["joinClaim"] === "1").length, 0);

      // 3) Plain non-admission LAN join still offers `Claim as my device`.
      ctrl.openJoinSheet(inbox.joins[2] as never);
      const claimBtns2 = dom.findAll(sheet, (n) => n.dataset["joinClaim"] === "1");
      assert.equal(claimBtns2.length, 1);

      // 3b) Overlay uses "Inspect" / "Inspect waiting invitation" instead of "Claim" on admissions.
      const ovPage = {
        line: "team-line",
        current: "team-line",
        lineOrder: ["team-line"],
        connected: true,
        quietMode: false,
        localDevice: "alice-mac",
        me: "lan:alice",
        localRawStatus: { adapters: [], accounts: [], remote_accounts: [] },
        snoozedUntil: new Map(),
        priorityOverrides: new Map(),
        archivedAlerts: new Set(),
        decisionHistory: [],
        primarySeats: new Map(),
        status: { objects: new Map() },
        allLines: new Map(),
        activeDecision: null,
        activeSpawn: null,
        activeProposal: null,
        activeJoin: null,
        pendingUndo: null,
        artifactLightbox: null,
        decisionCtxExpanded: false,
      };
      const ovCtrl = createOverlayController({
        page: ovPage,
        el: dom.el as never,
        isImeComposing: () => false,
        isEditableTarget: () => false,
        fmtSize: (b: number) => `${b} B`,
        extractClipboardFiles: () => [],
        normalizeAttachmentName: (f: File) => f.name,
        ask: (async () => ({ ok: true, result: {} })) as never,
        hubOfRules: () => null,
        collectAllLineSnapshots: () => [
          { line: "team-line", objects: new Map(), threads: new Map(), rules: null },
        ],
        visibleDecisionInbox: () => ({ proposals: [], joins: [inbox.joins[0] as never] }),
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
      ovCtrl.render(true);
      const ovPrimaryBtns = dom.findAll(
        dom.el("ov-list"),
        (n) => n.tag === "button" && n.dataset["ovPrimary"] === "1",
      );
      assert.equal(ovPrimaryBtns[0]?.title, "Inspect waiting invitation");
      ovCtrl.setMode("pill");
      const pillActBtns = dom.findAll(
        dom.el("ov-pill-content"),
        (n) => n.tag === "button" && n.className.includes("ov-pill-act"),
      );
      assert.equal(pillActBtns[0]?.textContent, "Inspect");

      // 4) Triage dock distinguishes admission joins from taking-part people and plain LAN joins.
      renderTriageDock({
        doc: dom.doc as never,
        dockEl: dom.el("triage-dock") as never,
        needsPill: dom.el("needs-pill") as never,
        forYouPill: null,
        objects: new Map(),
        threads: new Map(),
        localDevice: "alice-mac",
        me: "lan:alice",
        localAccounts: [],
        adapters: [],
        archivedAlerts: new Set(),
        otherLineBlockers: [],
        inbox: { rev: 7, proposals: [], joins: [inbox.joins[0] as never] },
        forYouSupported: false,
        forYouCounts: null,
        notDeliveredCount: 0,
        forYouElement: null,
        focusForYou: false,
        activeTab: "all",
        onSelectTab: () => {},
        priorityOverrides: new Map(),
        triageOpen: true,
        suppressDock: false,
        activeIndex: 0,
        now: 1_798_000_050_000,
        onToggleOpen: () => {},
        onClear: () => {},
        onOpenThread: () => {},
        onInspectSeat: () => {},
        onEnterSeat: () => {},
        onJumpOtherLine: () => {},
        onOpenProposal: () => {},
        onOpenJoin: () => {},
        onOpenDecision: () => {},
        onCyclePriority: () => {},
      });
      const triageText = dom.textOf(dom.el("triage-dock"));
      assert.match(triageText, /Invitation · Computer waiting to be checked/);
      assert.match(triageText, /Not taking part yet · run batolin invite admit in terminal/);
      assert.equal(triageText.includes("Only claim if this is your computer"), false);
    } finally {
      dom.restore();
    }
  });

  it("renders Ops People & invitations panel read-only with invites, openings, waiting computers, and strict DOM isolation of untrusted names", () => {
    const dom = installFakeDom(["people-body"]);
    try {
      const xssName = '<img src=x onerror="alert(1)">';
      const unsafeLine = "bad line; echo pwn";
      const rawLocal = {
        invites: [
          {
            line: "design-line",
            inviter: "lan:alice",
            prefix: "mick-",
            expires: 1_798_500_000_000,
          },
          {
            line: unsafeLine,
            inviter: xssName,
            prefix: "x-",
            expires: 1_798_500_000_000,
          },
        ],
        openings: [
          {
            line: "team-line",
            user: "lan:mick",
            role: "owner",
            until: 1_798_600_000_000,
            devices: [{ device_name: 'mick"macbook', check_code: "A7F2-91C4" }],
          },
          {
            line: "other-line",
            user: "lan:alice",
            role: "invited",
            until: 1_798_600_000_000,
          },
        ],
      };

      const invites = parseWaitingInvites(rawLocal);
      const openings = parseWaitingOpenings(rawLocal);
      assert.equal(invites.length, 2);
      assert.equal(openings.length, 2);

      const copied: string[] = [];
      const hostEl = dom.el("people-body");
      renderPeopleOpsPanel({
        doc: dom.doc as never,
        hostEl: hostEl as never,
        line: "team-line",
        me: "lan:alice",
        localDevice: "alice-mac",
        objects: new Map([
          ["pm", { seat: "pm", user: "lan:alice", state: "working", instance: "i1" }],
        ]),
        collaborators: parseCollaboratorList({
          line: "team-line",
          view: "owner",
          owner: "lan:alice",
          self: "lan:alice",
          collaborators: [{ user: "lan:mick", name: xssName, prefix: "mick-" }],
          stale: true,
        }),
        joins: normalizeDecisionInbox({
          rev: 1,
          proposals: [],
          joins: [
            {
              index: 4,
              device_name: 'evil"computer; rm -rf /',
              address: "192.168.1.90",
              created: 1_798_000_000_000,
              rejoin: false,
              admission: { name: "bad name!", line: "team-line" },
            },
          ],
        }).joins,
        invites,
        openings,
        copyText: (cmd) => {
          copied.push(cmd);
        },
      });

      // Zero `<img>` element created anywhere in the DOM tree (XSS string kept as pure text).
      assert.equal(dom.findAll(hostEl, (n) => n.tag === "img").length, 0);

      // Untrusted XSS name appears ONLY in standalone `<dd>` cells,
      // never inside `<p>`, `<h4>`, `<dt>`, or `<code>`.
      const nodesWithXss = dom.findAll(hostEl, (n) => n.textContent.includes("<img"));
      assert.ok(nodesWithXss.length >= 2);
      for (const n of nodesWithXss) {
        assert.equal(n.tag, "dd", "untrusted name must live strictly in its own <dd> cell");
        assert.equal(n.textContent, xssName);
      }

      // Every generated `<code>` terminal command uses only verified safe CLI words.
      const commands = dom.findAll(hostEl, (n) => n.tag === "code").map((n) => n.textContent);
      assert.ok(commands.includes("batolin collaborator rm team-line lan:mick"));
      assert.ok(commands.includes("batolin invite new"));
      assert.ok(commands.includes("batolin invite create team-line --to <name>"));
      assert.ok(commands.includes("batolin invite accept design-line"));
      assert.ok(commands.includes("batolin invite decline design-line"));
      assert.ok(commands.includes("batolin invite ls"), "unsafe line falls back to invite ls");
      assert.ok(commands.includes("batolin invite open team-line --to mick"));
      assert.ok(
        commands.includes("batolin invite admit"),
        "unsafe admission name falls back to bare batolin invite admit",
      );
      for (const cmd of commands) {
        assert.equal(cmd.includes("echo pwn"), false);
        assert.equal(cmd.includes("bad name!"), false);
        assert.equal(cmd.includes("rm -rf"), false);
      }

      const fullText = dom.textOf(hostEl);
      assert.match(fullText, /The hub cannot be reached right now: this list may be out of date\./);
      assert.match(fullText, /their computers are not shown to you/);
      assert.match(fullText, /takes part, with no seat yet: a session of theirs is still to join/);
      assert.match(fullText, /Computers waiting to be checked \(do not take part yet\)/);
      assert.match(fullText, /A7F2-91C4/);
      assert.match(
        fullText,
        /Waiting for the line owner to confirm which computer is yours; seats cannot write to each other yet\./,
      );

      const firstCopyBtn = dom.findAll(
        hostEl,
        (n) => n.tag === "button" && n.textContent === "Copy",
      )[0];
      assert.ok(firstCopyBtn !== undefined);
      firstCopyBtn.listeners["click"]?.[0]?.({});
      assert.equal(copied.length, 1);

      // Collaborator view in Ops: shows ONLY line owner and self + `batolin line leave`, zero other collaborators.
      renderPeopleOpsPanel({
        doc: dom.doc as never,
        hostEl: hostEl as never,
        line: "team-line",
        me: "lan:mick",
        localDevice: "mick-laptop",
        objects: new Map(),
        collaborators: parseCollaboratorList({
          line: "team-line",
          view: "collaborator",
          owner: "lan:alice",
          self: "lan:mick",
          collaborators: [
            { user: "lan:sam", name: "Sam", prefix: "sam-" },
            { user: "lan:mick", name: "Mick", prefix: "mick-" },
          ],
          stale: false,
        }),
        joins: [],
        invites: [],
        openings: [],
        copyText: () => {},
      });
      const collabOpsText = dom.textOf(hostEl);
      assert.match(collabOpsText, /Line owner/);
      assert.match(collabOpsText, /their computers are not shown to you/);
      assert.match(
        collabOpsText,
        /takes part, with no seat yet: a session of yours is still to join/,
      );
      assert.match(collabOpsText, /batolin line leave team-line/);
      assert.equal(/sam/i.test(collabOpsText), false);
    } finally {
      dom.restore();
    }
  });
});
