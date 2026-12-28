import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { createPopoversController } from "../src/ui/page/popovers.js";

// The page's own hints (popovers.js wireGlobalTooltips): a `title` is taken away while its hint is
// shown, or the browser would show one of its own, and is there again once the pointer has left.

/** A page with one button: what rests the pointer on it and takes it away, and the hint. */
function page(t: TestContext, title: string) {
  class Element {
    attrs = new Map<string, string>();
    dataset: Record<string, string> = {};
    style: Record<string, string> = {};
    classes = new Set<string>();
    classList = {
      add: (...cs: string[]) => {
        for (const c of cs) this.classes.add(c);
      },
      remove: (...cs: string[]) => {
        for (const c of cs) this.classes.delete(c);
      },
      toggle: (c: string, force?: boolean) => {
        const on = force === undefined ? !this.classes.has(c) : force;
        if (on) this.classes.add(c);
        else this.classes.delete(c);
        return on;
      },
      contains: (c: string) => this.classes.has(c),
    };
    hidden = true;
    textContent = "";
    getAttribute = (k: string) => this.attrs.get(k) ?? null;
    setAttribute = (k: string, v: string) => void this.attrs.set(k, v);
    removeAttribute = (k: string) => void this.attrs.delete(k);
    contains = (other: unknown) => other === this;
    getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 });
    closest(sel: string) {
      let cur: Element | null = this;
      while (cur !== null) {
        const has =
          (sel.includes("[title]") && cur.attrs.has("title")) ||
          (sel.includes("[data-ui-tip]") && "uiTip" in cur.dataset) ||
          (sel.includes('[aria-expanded="true"]') && cur.attrs.get("aria-expanded") === "true");
        if (has) return cur;
        cur = cur.parent;
      }
      return null;
    }
    parent: Element | null = null;
  }
  const hint = new Element();
  const button = new Element();
  button.setAttribute("title", title);
  const child = new Element();
  child.parent = button;
  button.contains = (other: unknown) => other === button || other === child;
  const heard: Record<string, (e: unknown) => void> = {};
  const g = globalThis as Record<string, unknown>;
  const fake: Record<string, unknown> = {
    Node: Element,
    Element,
    HTMLElement: Element,
    window: { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} },
    document: {
      getElementById: () => hint,
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        heard[type] = fn;
      },
    },
  };
  for (const [k, v] of Object.entries(fake)) {
    const was = g[k];
    g[k] = v;
    t.after(() => {
      g[k] = was;
    });
  }
  const ctrl = createPopoversController({ page: {}, el: () => hint } as never);
  ctrl.wireGlobalTooltips();
  return {
    ...{ hint, button, child, ctrl },
    enter: (target: Element = button) => heard["pointerover"]?.({ pointerType: "mouse", target }),
    leave: () => heard["pointerout"]?.({ target: button, relatedTarget: null }),
    title: () => button.getAttribute("title"),
  };
}

describe("the hint of a button", () => {
  // Fails if the title does not come back, or the browser's own hint is there beside the page's.
  it("shown while the pointer rests on it; its title is back after", (t) => {
    const p = page(t, "Collapse");
    p.enter();
    assert.deepEqual([p.hint.hidden, p.hint.textContent, p.title()], [false, "Collapse", null]);
    p.leave();
    assert.deepEqual([p.hint.hidden, p.title()], [true, "Collapse"]);
  });

  // Fails if the words a click gave it are lost to the old ones when the pointer leaves, or the old
  // ones come back the next time; also when it is to have none any more.
  it("given other words meanwhile: it keeps those", (t) => {
    for (const now of ["Expand", ""]) {
      const p = page(t, "Collapse");
      p.enter();
      p.button.setAttribute("title", now);
      p.leave();
      assert.equal(p.title(), now);
      p.enter();
      assert.equal(p.hint.hidden ? "" : p.hint.textContent, now);
      p.leave();
      assert.equal(p.title(), now);
    }
  });

  // Fails if moving the pointer within an expanded control brings its tooltip back over the open
  // menu/panel, or if the tooltip does not return once the menu closes (#1094).
  it("stays hidden while its menu or panel is open, and comes back once closed (#1094)", (t) => {
    const p = page(t, "Switch active line");
    p.button.setAttribute("aria-expanded", "false");
    p.enter();
    assert.deepEqual([p.hint.hidden, p.hint.textContent], [false, "Switch active line"]);

    // Opening its menu marks aria-expanded="true" and hides the shown tooltip immediately.
    p.button.setAttribute("aria-expanded", "true");
    p.ctrl.hideUiTooltip();
    assert.deepEqual([p.hint.hidden, p.title()], [true, "Switch active line"]);

    // Moving the pointer across the button and its inner spans keeps both custom & native tooltips hidden.
    p.enter(p.button);
    assert.equal(p.hint.hidden, true);
    assert.equal(
      p.title(),
      null,
      "native title is also suppressed while pointer stays on expanded control",
    );
    p.enter(p.child);
    assert.equal(p.hint.hidden, true);

    // Leaving restores title; once closed (aria-expanded="false"), hovering shows the tooltip again.
    p.leave();
    assert.equal(p.title(), "Switch active line");
    p.button.setAttribute("aria-expanded", "false");
    p.enter(p.child);
    assert.deepEqual([p.hint.hidden, p.hint.textContent], [false, "Switch active line"]);
    p.leave();
    assert.deepEqual([p.hint.hidden, p.title()], [true, "Switch active line"]);
  });
});
