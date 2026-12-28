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
      const has =
        (sel.includes("[title]") && this.attrs.has("title")) ||
        (sel.includes("[data-ui-tip]") && "uiTip" in this.dataset);
      return has ? this : null;
    }
  }
  const hint = new Element();
  const button = new Element();
  button.setAttribute("title", title);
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
  createPopoversController({ page: {}, el: () => hint } as never).wireGlobalTooltips();
  return {
    ...{ hint, button },
    enter: () => heard["pointerover"]?.({ pointerType: "mouse", target: button }),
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
});
