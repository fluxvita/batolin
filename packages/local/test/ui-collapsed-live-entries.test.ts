import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSeatDrawerController } from "../src/ui/page/seat-drawer.js";

type FakeListener = (e: Record<string, unknown>) => unknown;

interface FakeEl {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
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
  scrollHeight: number;
  clientHeight: number;
  dataset: Record<string, string>;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  readonly childNodes: FakeEl[];
  parentNode: FakeEl | null;
  listeners: Record<string, FakeListener[]>;
  classList: {
    set: Set<string>;
    add: (...cs: string[]) => void;
    remove: (...cs: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  appendChild: (n: FakeEl) => FakeEl;
  append: (...ns: FakeEl[]) => void;
  remove: () => void;
  replaceChildren: (...ns: FakeEl[]) => void;
  addEventListener: (ev: string, fn: FakeListener) => void;
  getAttribute: (k: string) => string | null;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  contains: (other: FakeEl | null) => boolean;
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
}

function installFakeDom(ids: string[]) {
  const byId = new Map<string, FakeEl>();

  const makeEl = (tag: string, id = ""): FakeEl => {
    const set = new Set<string>();
    const node: FakeEl = {
      tag,
      id,
      className: "",
      textContent: "",
      value: "",
      type: "",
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
      scrollHeight: 0,
      clientHeight: 0,
      dataset: {},
      style: {},
      attrs: {},
      children: [],
      get childNodes() {
        return node.children;
      },
      parentNode: null,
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
      remove: () => {
        if (node.parentNode === null) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      replaceChildren: (...ns) => {
        for (const prev of node.children) prev.parentNode = null;
        for (const n of ns) n.parentNode = node;
        node.children = [...ns];
      },
      addEventListener: (ev, fn) => {
        const list = node.listeners[ev] ?? [];
        list.push(fn);
        node.listeners[ev] = list;
      },
      getAttribute: (k) => node.attrs[k] ?? null,
      setAttribute: (k, v) => {
        node.attrs[k] = v;
      },
      removeAttribute: (k) => {
        delete node.attrs[k];
      },
      contains: (other) => {
        if (other === null) return false;
        if (other === node) return true;
        return node.children.some((c) => c.contains(other));
      },
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    return node;
  };

  const roots = ids.map((id) => {
    const n = makeEl("div", id);
    byId.set(id, n);
    return n;
  });

  const findById = (id: string, cur: FakeEl): FakeEl | null => {
    if (cur.id === id) return cur;
    for (const ch of cur.children) {
      const hit = findById(id, ch);
      if (hit !== null) return hit;
    }
    return null;
  };

  const findAll = (cur: FakeEl, pred: (n: FakeEl) => boolean): FakeEl[] => {
    const out: FakeEl[] = [];
    if (pred(cur)) out.push(cur);
    for (const ch of cur.children) out.push(...findAll(ch, pred));
    return out;
  };

  const fakeDocument = {
    activeElement: null as FakeEl | null,
    body: makeEl("body"),
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (txt: string) => ({ ...makeEl("#text"), textContent: txt }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: (id: string) => {
      const top = byId.get(id);
      if (top !== undefined) return top;
      for (const r of roots) {
        const hit = findById(id, r);
        if (hit !== null) return hit;
      }
      return null;
    },
  };

  const g = globalThis as Record<string, unknown>;
  const prevDoc = g["document"];
  const prevRaf = g["requestAnimationFrame"];
  const prevCaf = g["cancelAnimationFrame"];
  const prevWin = g["window"];
  const prevHTMLEl = g["HTMLElement"];
  const prevHTMLBtn = g["HTMLButtonElement"];

  g["document"] = fakeDocument;
  g["requestAnimationFrame"] = (fn: () => void) => {
    fn();
    return 0;
  };
  g["cancelAnimationFrame"] = () => {};
  g["window"] = { matchMedia: () => ({ matches: true }) };
  g["HTMLElement"] = class {};
  g["HTMLButtonElement"] = class {};

  return {
    el: (id: string) => byId.get(id) ?? makeEl("div", id),
    findAll,
    restore: () => {
      g["document"] = prevDoc;
      g["requestAnimationFrame"] = prevRaf;
      g["cancelAnimationFrame"] = prevCaf;
      g["window"] = prevWin;
      g["HTMLElement"] = prevHTMLEl;
      g["HTMLButtonElement"] = prevHTMLBtn;
    },
  };
}

interface LiveEntry {
  at: string;
  kind: string;
  tool: string | null;
  text: string;
}

function createTranscriptHarness(
  dom: ReturnType<typeof installFakeDom>,
  fallbackEntries: LiveEntry[],
) {
  const liveEntries: LiveEntry[] = [];
  const seatObj = {
    seat: "coder",
    state: "working",
    device_name: "mac",
    user: "alice",
    signals: { transcript: fallbackEntries },
  };
  const page = {
    line: "line-a",
    queueLine: "line-a",
    queueSeat: "coder",
    localDevice: "mac",
    me: "alice",
    transcriptFilter: "chat",
    transcriptEntries: liveEntries,
    transcriptError: null,
    transcriptId: null,
    transcriptSeat: "coder",
    nextId: 1,
    connected: true,
    status: { objects: new Map([["coder", seatObj]]) },
    allLines: new Map(),
  };
  const drawerCtrl = createSeatDrawerController({
    page: page as never,
    el: dom.el as never,
    ask: (async () => ({ ok: true as const, result: [] })) as never,
    sendWs: () => true,
    captureFocusTarget: () => null,
    restoreFocusTarget: () => {},
    closeMenus: () => {},
    copyText: () => {},
    showReceipt: () => {},
    recordHistory: () => {},
    draw: () => {},
  });
  return { drawerCtrl, liveEntries, list: dom.el("drawer-tx-list") };
}

describe("batolin ui: seat-drawer mid-replay collapsedLiveEntries guard (#632)", () => {
  it("keeps an expanded fallback fold open when an earlier live step arrives first during replay", () => {
    const dom = installFakeDom([
      "drawer-tx-list",
      "drawer-tx-notice",
      "drawer-tx-scope",
      "drawer-tx-badge",
    ]);
    try {
      // Status fallback only holds the tail of the turn (step 2, without earlier step 1).
      const { drawerCtrl, liveEntries, list } = createTranscriptHarness(dom, [
        { at: "2026-12-24T10:00:00Z", kind: "user", tool: null, text: "Check build" },
        { at: "2026-12-24T10:00:08Z", kind: "tool_result", tool: "run_command", text: "ok" },
        { at: "2026-12-24T10:00:10Z", kind: "assistant", tool: null, text: "Build succeeded." },
      ]);

      // 1. User opens the fold while viewing the fallback transcript.
      drawerCtrl.renderSeatTranscript();
      const fallbackFold = dom.findAll(
        list,
        (n) => n.tag === "details" && n.className.includes("tx-fold"),
      )[0];
      assert.ok(fallbackFold !== undefined);
      fallbackFold.open = true;

      // 2. Live replay streams the earlier turn step first (not present in the fallback tail).
      liveEntries.push(
        { at: "2026-12-24T10:00:00Z", kind: "user", tool: null, text: "Check build" },
        {
          at: "2026-12-24T10:00:05Z",
          kind: "tool_call",
          tool: "run_command",
          text: "pnpm build",
        },
      );
      drawerCtrl.renderSeatTranscript();
      const earlyFold = dom.findAll(
        list,
        (n) => n.tag === "details" && n.className.includes("tx-fold"),
      )[0];
      assert.ok(earlyFold !== undefined);
      assert.equal(earlyFold.open, false);

      // Even if a closed-state toggle fires on that never-expanded fold, it must not poison replay.
      earlyFold.listeners["toggle"]?.[0]?.({});

      // 3. Once the fallback-matched step arrives mid-replay, the fold must open as requested.
      liveEntries.push({
        at: "2026-12-24T10:00:08Z",
        kind: "tool_result",
        tool: "run_command",
        text: "ok",
      });
      drawerCtrl.renderSeatTranscript();
      const matchedFold = dom.findAll(
        list,
        (n) => n.tag === "details" && n.className.includes("tx-fold"),
      )[0];
      assert.ok(matchedFold !== undefined);
      assert.equal(
        matchedFold.open,
        true,
        "never-expanded earlier replay step must not block a matching expanded fallback step",
      );
    } finally {
      dom.restore();
    }
  });

  it("still remembers genuine mid-replay collapses when an already-open fold is closed via toggle or snapshot", () => {
    const dom = installFakeDom([
      "drawer-tx-list",
      "drawer-tx-notice",
      "drawer-tx-scope",
      "drawer-tx-badge",
    ]);
    try {
      const { drawerCtrl, liveEntries, list } = createTranscriptHarness(dom, [
        { at: "2026-12-24T10:00:00Z", kind: "user", tool: null, text: "Check build" },
        {
          at: "2026-12-24T10:00:05Z",
          kind: "tool_call",
          tool: "run_command",
          text: "pnpm build",
        },
        { at: "2026-12-24T10:00:08Z", kind: "tool_result", tool: "run_command", text: "ok" },
      ]);

      // Open the fallback fold first so both steps are recorded in fallback keys.
      drawerCtrl.renderSeatTranscript();
      const fallbackFold = dom.findAll(
        list,
        (n) => n.tag === "details" && n.className.includes("tx-fold"),
      )[0];
      assert.ok(fallbackFold !== undefined);
      fallbackFold.open = true;

      // Live replay opens the fold as step 1 arrives.
      liveEntries.push(
        { at: "2026-12-24T10:00:00Z", kind: "user", tool: null, text: "Check build" },
        {
          at: "2026-12-24T10:00:05Z",
          kind: "tool_call",
          tool: "run_command",
          text: "pnpm build",
        },
      );
      drawerCtrl.renderSeatTranscript();
      const openLiveFold = dom.findAll(
        list,
        (n) => n.tag === "details" && n.className.includes("tx-fold"),
      )[0];
      assert.equal(openLiveFold?.open, true);
      assert.ok(openLiveFold !== undefined);

      // User collapses the already-open fold via toggle before step 2 arrives.
      openLiveFold.open = false;
      openLiveFold.listeners["toggle"]?.[0]?.({});

      // Step 2 arrives mid-replay: the fold must stay closed.
      liveEntries.push({
        at: "2026-12-24T10:00:08Z",
        kind: "tool_result",
        tool: "run_command",
        text: "ok",
      });
      drawerCtrl.renderSeatTranscript();
      const stayedClosed = dom.findAll(
        list,
        (n) => n.tag === "details" && n.className.includes("tx-fold"),
      )[0];
      assert.equal(
        stayedClosed?.open,
        false,
        "explicit mid-replay collapse via toggle must stay closed when later sibling steps arrive",
      );

      // Sync finishes replay cleanly.
      drawerCtrl.renderSeatTranscript({ replaySynced: true });
      const syncedClosed = dom.findAll(
        list,
        (n) => n.tag === "details" && n.className.includes("tx-fold"),
      )[0];
      assert.equal(syncedClosed?.open, false);
    } finally {
      dom.restore();
    }
  });
});
