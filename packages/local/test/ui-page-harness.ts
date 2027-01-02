// Shared DOM stand-ins and browser/session helpers for modularized ui-page-*.test.ts suites.

import assert from "node:assert/strict";
import { STORAGE_KEY } from "../src/ui/page/boot.js";

export const PAGE = new URL("../src/ui/page/", import.meta.url);
export const TOKEN = "BBBBBBBBBBBBBBBBBBBBBB";

export const EXPECTED_PAGE_SCRIPTS = [
  "app.js",
  "avatars.js",
  "board-edges.js",
  "boot.js",
  "canvas-camera.js",
  "canvas-shared.js",
  "capabilities.js",
  "collab-view.js",
  "collab.js",
  "constellation-interior.js",
  "constellation.js",
  "dom.js",
  "drawer-compose.js",
  "ending-lines.js",
  "for-you.js",
  "graph.js",
  "hub-notices.js",
  "icons.js",
  "inbox-sheet.js",
  "line-describe.js",
  "line-rail.js",
  "message-flight.js",
  "model.js",
  "motion.js",
  "not-delivered.js",
  "notify.js",
  "ops-view.js",
  "overlay.js",
  "overview.js",
  "perm-inspector.js",
  "popovers.js",
  "same-seat.js",
  "seat-drawer.js",
  "seat-form.js",
  "seat-rebind.js",
  "stats-view.js",
  "text.js",
  "threads.js",
  "timeline-rail.js",
  "triage-dock.js",
  "wakes.js",
  "work-hours.js",
];

export function browser(o: {
  hash: string;
  kept?: string;
  registrations?: unknown[] | "throws" | "none";
  fetchReply?: { status: number; body: unknown };
}) {
  const replaced: string[] = [];
  const store = new Map<string, string>(o.kept === undefined ? [] : [[STORAGE_KEY, o.kept]]);
  const fetched: { url: string; init: Record<string, unknown> }[] = [];
  const location = { hash: o.hash, pathname: "/prefix/" };
  const env = {
    location,
    history: {
      replaceState: (_d: unknown, _u: string, url: string) => {
        replaced.push(url);
        location.hash = "";
      },
    },
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
    navigator:
      o.registrations === "none"
        ? {}
        : {
            serviceWorker: {
              getRegistrations: async () => {
                if (o.registrations === "throws") throw new Error("no");
                return (o.registrations as unknown[] | undefined) ?? [];
              },
            },
          },
    fetch: async (url: string, init: Record<string, unknown>) => {
      // The address is already wiped when the exchange is made.
      assert.equal(location.hash, "", "the token is out of the address first");
      fetched.push({ url, init });
      const r = o.fetchReply ?? { status: 200, body: { ok: true, credential: "CRED" } };
      return { status: r.status, json: async () => r.body };
    },
  };
  return { env, replaced, store, fetched };
}

export type FakeEl = {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  autocomplete: string;
  placeholder: string;
  title: string;
  href?: string;
  target?: string;
  rel?: string;
  spellcheck: boolean;
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  open: boolean;
  tabIndex: number;
  scrollTop: number;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  readonly childNodes: FakeEl[];
  listeners: Record<
    string,
    ((ev: { preventDefault?: () => void; stopPropagation?: () => void }) => unknown)[]
  >;
  classList: {
    set: Set<string>;
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  parentNode: FakeEl | null;
  style: Record<string, string>;
  readonly nextElementSibling: FakeEl | null;
  appendChild: (n: FakeEl) => FakeEl;
  append: (...ns: FakeEl[]) => void;
  prepend: (...ns: FakeEl[]) => void;
  insertBefore: (n: FakeEl, ref: FakeEl | null) => FakeEl;
  remove: () => void;
  replaceChildren: (...ns: FakeEl[]) => void;
  addEventListener: (
    ev: string,
    fn: (e: { preventDefault?: () => void; stopPropagation?: () => void }) => unknown,
  ) => void;
  getAttribute: (k: string) => string | null;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  focus: () => void;
  blur: () => void;
  contains: (other: FakeEl | null) => boolean;
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
  getBoundingClientRect: () => { width: number; height: number; top: number; left: number };
  dispatch: (ev: string) => Promise<void>;
  dispatchWithOutcome: (ev: string) => Promise<{ defaultPrevented: boolean }>;
};

export function installFakeDom(ids: string[]) {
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
      dataset: {},
      style: {},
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
      get nextElementSibling() {
        if (node.parentNode === null) return null;
        const idx = node.parentNode.children.indexOf(node);
        return idx >= 0 ? (node.parentNode.children[idx + 1] ?? null) : null;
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
      prepend: (...ns) => {
        for (const n of ns) n.parentNode = node;
        node.children.unshift(...ns);
      },
      insertBefore: (n, ref) => {
        n.remove();
        n.parentNode = node;
        if (ref === null) {
          node.children.push(n);
          return n;
        }
        const idx = node.children.indexOf(ref);
        if (idx < 0) node.children.push(n);
        else node.children.splice(idx, 0, n);
        return n;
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
      focus: () => {
        fakeDocument.activeElement = node;
      },
      blur: () => {
        if (fakeDocument.activeElement === node) fakeDocument.activeElement = null;
      },
      contains: (other) => {
        if (other === null) return false;
        if (other === node) return true;
        return node.children.some((c) => c.contains(other));
      },
      querySelector: (sel: string) => {
        const direct = sel.startsWith(":scope >");
        const rest = direct ? sel.slice(8).trim() : sel.trim();
        const tagMatch = /^([a-zA-Z0-9-]+)/.exec(rest);
        const wantTag = tagMatch !== null ? (tagMatch[1] ?? "") : "";
        const clsMatches = [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1] ?? "");
        const attrMatches = [...rest.matchAll(/\[([A-Za-z0-9_-]+)(?:="([^"]*)")?\]/g)].map((m) => ({
          k: m[1] ?? "",
          v: m[2],
        }));
        if (wantTag === "" && clsMatches.length === 0 && attrMatches.length === 0) return null;
        const hasCls = (el: FakeEl, c: string) =>
          el.classList.contains(c) ||
          el.className.split(/\s+/).includes(c) ||
          (el.attrs["class"] ?? "").split(/\s+/).includes(c);
        const matches = (ch: FakeEl) =>
          (wantTag === "" || ch.tag === wantTag) &&
          clsMatches.every((c) => hasCls(ch, c)) &&
          attrMatches.every(({ k, v }) =>
            v === undefined ? ch.attrs[k] !== undefined : ch.attrs[k] === v,
          );
        if (direct) return node.children.find(matches) ?? null;
        const findRec = (cur: FakeEl): FakeEl | null => {
          for (const ch of cur.children) {
            if (matches(ch)) return ch;
            const sub = findRec(ch);
            if (sub !== null) return sub;
          }
          return null;
        };
        return findRec(node);
      },
      querySelectorAll: (sel: string) => {
        const clsMatches = [...sel.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1] ?? "");
        const attrMatches = [...sel.matchAll(/\[([A-Za-z0-9_-]+)(?:="([^"]*)")?\]/g)].map((m) => ({
          k: m[1] ?? "",
          v: m[2],
        }));
        const hasCls = (el: FakeEl, c: string) =>
          el.classList.contains(c) ||
          el.className.split(/\s+/).includes(c) ||
          (el.attrs["class"] ?? "").split(/\s+/).includes(c);
        const out: FakeEl[] = [];
        const walk = (cur: FakeEl) => {
          for (const ch of cur.children) {
            const okCls = clsMatches.every((c) => hasCls(ch, c));
            const okAttr = attrMatches.every(({ k, v }) =>
              v === undefined ? ch.attrs[k] !== undefined : ch.attrs[k] === v,
            );
            if (okCls && okAttr) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      getBoundingClientRect: () => ({ width: 80, height: 28, top: 0, left: 0 }),
      dispatch: async (ev) => {
        for (const fn of node.listeners[ev] ?? []) {
          await fn({ preventDefault: () => {}, stopPropagation: () => {} });
        }
      },
      dispatchWithOutcome: async (ev) => {
        let defaultPrevented = false;
        for (const fn of node.listeners[ev] ?? []) {
          await fn({
            preventDefault: () => {
              defaultPrevented = true;
            },
            stopPropagation: () => {},
          });
        }
        return { defaultPrevented };
      },
    };
    return node;
  };

  const roots: FakeEl[] = ids.map((id) => {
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
  const body = makeEl("body");
  const fakeDocument = {
    activeElement: null as FakeEl | null,
    body,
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
  const prevDoc = (globalThis as Record<string, unknown>)["document"];
  const prevRaf = (globalThis as Record<string, unknown>)["requestAnimationFrame"];
  const prevCaf = (globalThis as Record<string, unknown>)["cancelAnimationFrame"];
  const prevWin = (globalThis as Record<string, unknown>)["window"];
  const prevHTMLEl = (globalThis as Record<string, unknown>)["HTMLElement"];
  const prevHTMLBtn = (globalThis as Record<string, unknown>)["HTMLButtonElement"];
  (globalThis as Record<string, unknown>)["document"] = fakeDocument;
  (globalThis as Record<string, unknown>)["requestAnimationFrame"] = (fn: () => void) => {
    fn();
    return 0;
  };
  (globalThis as Record<string, unknown>)["cancelAnimationFrame"] = () => {};
  (globalThis as Record<string, unknown>)["window"] = {
    matchMedia: () => ({ matches: true }),
  };
  (globalThis as Record<string, unknown>)["HTMLElement"] = class {};
  (globalThis as Record<string, unknown>)["HTMLButtonElement"] = class {};

  const restore = () => {
    (globalThis as Record<string, unknown>)["document"] = prevDoc;
    (globalThis as Record<string, unknown>)["requestAnimationFrame"] = prevRaf;
    (globalThis as Record<string, unknown>)["cancelAnimationFrame"] = prevCaf;
    (globalThis as Record<string, unknown>)["window"] = prevWin;
    (globalThis as Record<string, unknown>)["HTMLElement"] = prevHTMLEl;
    (globalThis as Record<string, unknown>)["HTMLButtonElement"] = prevHTMLBtn;
  };
  return {
    doc: fakeDocument,
    el: (id: string) => byId.get(id) ?? makeEl("div", id),
    findAll,
    restore,
  };
}

export async function flush() {
  await new Promise((r) => setTimeout(r, 0));
}

export async function waitUntil(
  check: () => boolean,
  label: string,
  timeoutMs = 5_000,
  intervalMs = 10,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) {
      assert.fail(`timed out after ${timeoutMs} ms waiting for: ${label}`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
