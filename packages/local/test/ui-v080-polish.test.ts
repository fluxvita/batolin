import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { uiAssets } from "../src/ui/assets.ts";
import { collectBackgroundTasks } from "../src/ui/page/graph.js";
import { iconEl } from "../src/ui/page/icons.js";
import {
  createPopoversController,
  hasOpenTopPopover,
  shouldSuppressTooltipForOpenPopovers,
} from "../src/ui/page/popovers.js";

type FakeEl = {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  style: Record<string, string>;
  children: FakeEl[];
  readonly childNodes: FakeEl[];
  parentNode: FakeEl | null;
  listeners: Record<string, ((ev: Record<string, unknown>) => unknown)[]>;
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  classList: {
    set: Set<string>;
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  append: (...ns: FakeEl[]) => void;
  replaceChildren: (...ns: FakeEl[]) => void;
  addEventListener: (ev: string, fn: (e: Record<string, unknown>) => unknown) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  closest: (sel: string) => FakeEl | null;
  contains: (other: FakeEl | null) => boolean;
  getBoundingClientRect: () => FakeEl["rect"];
  focus: () => void;
  dispatch: (ev: string) => Promise<void>;
};

function installFakeDom(ids: string[]) {
  const byId = new Map<string, FakeEl>();
  let focusedEl: FakeEl | null = null;

  const makeEl = (tag: string, id = ""): FakeEl => {
    const set = new Set<string>();
    const node: FakeEl = {
      tag,
      id,
      className: "",
      textContent: "",
      hidden: false,
      dataset: {},
      attrs: {},
      style: {},
      children: [],
      get childNodes() {
        return node.children;
      },
      parentNode: null,
      listeners: {},
      rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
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
      append: (...ns) => {
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
        }
      },
      replaceChildren: (...ns) => {
        for (const c of node.children) c.parentNode = null;
        node.children = [];
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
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
      },
      getAttribute: (k) => node.attrs[k] ?? null,
      removeAttribute: (k) => {
        delete node.attrs[k];
      },
      closest: (sel) => {
        let cur: FakeEl | null = node;
        while (cur !== null) {
          if (sel === "header.top" && cur.tag === "header" && cur.className.includes("top")) {
            return cur;
          }
          if (sel.startsWith("#") && cur.id === sel.slice(1)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      contains: (other) => {
        if (other === null) return false;
        if (other === node) return true;
        return node.children.some((c) => c.contains(other));
      },
      getBoundingClientRect: () => node.rect,
      focus: () => {
        focusedEl = node;
      },
      dispatch: async (ev) => {
        for (const fn of node.listeners[ev] ?? []) {
          await fn({ preventDefault: () => {}, stopPropagation: () => {} });
        }
      },
    };
    return node;
  };

  for (const id of ids) byId.set(id, makeEl("div", id));

  const doc = {
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (text: string) => {
      const n = makeEl("#text");
      n.textContent = text;
      return n;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: () => null,
  };

  const g = globalThis as unknown as Record<string, unknown>;
  const prevDoc = g["document"];
  g["document"] = doc;

  const findAll = (root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl[] => {
    const out: FakeEl[] = [];
    if (pred(root)) out.push(root);
    for (const c of root.children) out.push(...findAll(c, pred));
    return out;
  };

  const allText = (root: FakeEl): string => {
    const parts: string[] = [];
    const walk = (n: FakeEl) => {
      if (n.textContent) parts.push(n.textContent);
      for (const c of n.children) walk(c);
    };
    walk(root);
    return parts.join(" ");
  };

  return {
    doc,
    makeEl,
    el: (id: string) => {
      const n = byId.get(id);
      if (n === undefined) throw new Error(`missing #${id}`);
      return n;
    },
    findAll,
    allText,
    focused: () => focusedEl,
    restore: () => {
      if (prevDoc === undefined) delete g["document"];
      else g["document"] = prevDoc;
    },
  };
}

describe("batolin ui: v0.8.0 header, background popover, tooltip suppression, and rest-note fixes", () => {
  it("renders #bg-popover from real collectBackgroundTasks data, opens target seat drawer, restores focus on close, and auto-closes when tasks clear", async () => {
    const dom = installFakeDom([
      "bg-pill",
      "bg-popover",
      "history-popover",
      "history-toggle-btn",
      "notify-popover",
      "notify-toggle-btn",
      "ui-tooltip",
    ]);
    try {
      dom.el("bg-popover").hidden = true;
      dom.el("history-popover").hidden = true;
      dom.el("notify-popover").hidden = true;
      dom.el("ui-tooltip").hidden = true;

      let snaps = [
        {
          line: "my-fleet",
          objects: new Map<string, Record<string, unknown>>([
            [
              "builder",
              {
                seat: "builder",
                instance: "inst-1",
                state: "working",
                signals: {
                  background: {
                    state: "known",
                    count: 2,
                    by_type: { shell: 1, subagent: 1 },
                    items: [
                      {
                        id: "bg-1",
                        kind: "shell",
                        label: "pnpm test:watch",
                        detail: "watching packages/local",
                      },
                      {
                        id: "bg-2",
                        kind: "subagent",
                        label: "Audit CSS layout",
                        paused: false,
                      },
                    ],
                  },
                },
              },
            ],
          ]),
        },
      ];

      const opened: { seat: string; line?: string }[] = [];
      const page = {
        bgPopoverOpen: true,
        historyPopoverOpen: false,
        notifyPopoverOpen: false,
        snoozedUntil: new Map<string, number>(),
        decisionHistory: [],
        notifyPrefs: { sound: true, desktop: false, forYouDesktop: false, sla: true },
      };

      const ctrl = createPopoversController({
        page,
        el: dom.el as never,
        isOverlaySurface: false,
        saveNotifyPrefs: () => {},
        playNotificationChime: () => {},
        showLiveNudge: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        draw: () => {},
        renderOverlay: () => {},
        renderSeatDrawer: () => {},
        setQuietMode: () => {},
        collectBackgroundSummary: () => collectBackgroundTasks(snaps as never),
        openSeatDrawer: (seat, opts) =>
          opened.push({ seat, ...(opts?.line !== undefined ? { line: opts.line } : {}) }),
      });

      ctrl.renderBackgroundPopover();
      const pop = dom.el("bg-popover");
      assert.equal(pop.hidden, false);
      assert.equal(ctrl.isBackgroundPopoverOpen(), true);
      const txt = dom.allText(pop);
      assert.match(txt, /Background tasks/);
      assert.match(txt, /2 running/);
      assert.match(txt, /@builder/);
      assert.match(txt, /my-fleet/);
      assert.match(txt, /pnpm test:watch/);
      assert.match(txt, /Audit CSS layout/);

      // Clicking "Open seat" closes popover and jumps to that seat drawer
      const openBtn = dom
        .findAll(pop, (n) => n.tag === "button")
        .find((b) => b.textContent === "Open seat");
      assert.ok(openBtn !== undefined);
      await openBtn.dispatch("click");
      assert.equal(pop.hidden, true);
      assert.equal(page.bgPopoverOpen, false);
      assert.deepEqual(opened, [{ seat: "builder", line: "my-fleet" }]);

      // Re-open and verify restoreFocus returns focus to #bg-pill on Escape close
      page.bgPopoverOpen = true;
      ctrl.renderBackgroundPopover();
      assert.equal(ctrl.isBackgroundPopoverOpen(), true);
      ctrl.closeBackgroundPopover({ restoreFocus: true });
      assert.equal(dom.focused(), dom.el("bg-pill"));
      assert.equal(dom.el("bg-pill").getAttribute("aria-expanded"), "false");

      // Clearing all background tasks auto-closes an open popover
      page.bgPopoverOpen = true;
      snaps = [{ line: "my-fleet", objects: new Map() }];
      ctrl.renderBackgroundPopover();
      assert.equal(pop.hidden, true);
      assert.equal(page.bgPopoverOpen, false);
    } finally {
      dom.restore();
    }
  });

  it("suppresses #ui-tooltip on sibling header buttons and overlapping regions while any top popover is open (#1094)", () => {
    const dom = installFakeDom([
      "hours-popover",
      "notify-popover",
      "history-popover",
      "bg-popover",
      "ui-menu",
      "avatar-popover",
    ]);
    try {
      for (const id of [
        "hours-popover",
        "notify-popover",
        "history-popover",
        "bg-popover",
        "ui-menu",
        "avatar-popover",
      ]) {
        dom.el(id).hidden = true;
      }

      const header = dom.makeEl("header");
      header.className = "top";
      const notifyBtn = dom.makeEl("button", "notify-toggle-btn");
      header.append(notifyBtn);
      const canvasBtn = dom.makeEl("button", "canvas-btn");
      const insidePopoverBtn = dom.makeEl("button", "inside-hours");
      dom.el("hours-popover").append(insidePopoverBtn);
      dom.el("hours-popover").rect = {
        left: 950,
        top: 52,
        right: 1266,
        bottom: 305,
        width: 316,
        height: 253,
      };

      assert.equal(hasOpenTopPopover(dom.doc as never), false);
      assert.equal(
        shouldSuppressTooltipForOpenPopovers(notifyBtn as never, null, dom.doc as never),
        false,
      );

      // Open #hours-popover: sibling header button MUST be suppressed
      dom.el("hours-popover").hidden = false;
      assert.equal(hasOpenTopPopover(dom.doc as never), true);
      assert.equal(
        shouldSuppressTooltipForOpenPopovers(notifyBtn as never, null, dom.doc as never),
        true,
        "sibling header button tooltip must be suppressed while a top popover is open",
      );

      // Non-header button whose tooltip rectangle overlaps #hours-popover is suppressed
      assert.equal(
        shouldSuppressTooltipForOpenPopovers(
          canvasBtn as never,
          { left: 1000, top: 60, right: 1120, bottom: 86 },
          dom.doc as never,
        ),
        true,
      );
      // Non-header button far from #hours-popover is NOT suppressed
      assert.equal(
        shouldSuppressTooltipForOpenPopovers(
          canvasBtn as never,
          { left: 40, top: 500, right: 160, bottom: 526 },
          dom.doc as never,
        ),
        false,
      );
      // Button inside #hours-popover itself is NOT suppressed
      assert.equal(
        shouldSuppressTooltipForOpenPopovers(
          insidePopoverBtn as never,
          { left: 980, top: 120, right: 1080, bottom: 146 },
          dom.doc as never,
        ),
        false,
      );
    } finally {
      dom.restore();
    }
  });

  it("distinguishes #history-toggle-btn icon from #hours-btn clock and keeps CSS guards for board-rest-note and 420px top-right", () => {
    const dom = installFakeDom([]);
    try {
      const assets = uiAssets();
      const html = String(assets.get("")?.body ?? "");
      assert.match(
        html,
        /id="history-toggle-btn"[^>]*><span class="btn-ic" data-icon="history"><\/span>/,
        "#history-toggle-btn must use distinct history icon instead of clock",
      );
      const historySvg = iconEl(dom.doc as never, "history", { size: 14 });
      assert.equal(historySvg.children.length, 2, "history icon must render 2 SVG paths");

      const css = readFileSync(new URL("../src/ui/page/app.css", import.meta.url), "utf8");
      assert.match(
        css,
        /body\.has-board-threads\s+\.board-rest-note\s*\{\s*display:\s*none;/,
        "board-rest-note must hide when board-threads drawer shrinks the canvas",
      );
      assert.match(
        css,
        /@media\s*\(max-width:\s*520px\)\s*\{[\s\S]*?\.top-right\s+#quick-dispatch-btn/,
        "narrow <=520px media query must compact top-right controls so #quick-dispatch-btn and #status stay inside 420px",
      );
    } finally {
      dom.restore();
    }
  });
});
