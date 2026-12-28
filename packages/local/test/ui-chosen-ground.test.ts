import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { updateSegmentedSlider } from "../src/ui/page/motion.js";

// The ground under the chosen button of a group (motion.js updateSegmentedSlider): the button's icon
// is nearly white, so where the ground is missing nothing is seen of it (#751).

/** A group of two buttons, not shown yet, and what tells of a change of its size. */
function group(t: TestContext) {
  class HTMLElement {
    style: Record<string, string> = {};
    className = "";
    offsetWidth = 0;
    offsetLeft = 0;
    parentElement: HTMLElement | null = null;
    children: HTMLElement[] = [];
  }
  const [box, slider, one, two] = [0, 1, 2, 3].map(() => new HTMLElement()) as [
    HTMLElement,
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ];
  box.children = [slider, one, two];
  for (const x of box.children) x.parentElement = box;
  const watched = new Map<HTMLElement, () => void>();
  let watchers = 0;
  const fake: Record<string, unknown> = {
    HTMLElement,
    document: {
      getElementById: () => slider,
      querySelector: (s: string) => (s === "#one" ? one : two),
    },
    ResizeObserver: class {
      told: () => void;
      constructor(told: () => void) {
        this.told = told;
        watchers++;
      }
      observe(x: HTMLElement) {
        watched.set(x, this.told);
      }
    },
  };
  const g = globalThis as Record<string, unknown>;
  for (const [k, v] of Object.entries(fake)) {
    const was = g[k];
    g[k] = v;
    t.after(() => {
      g[k] = was;
    });
  }
  return {
    watchers: () => watchers,
    /** The buttons are `width` wide now, and whoever watches `what` is told. */
    sized: (width: number, what: "group" | "button" = "group") => {
      one.offsetWidth = width;
      two.offsetWidth = width;
      two.offsetLeft = width;
      watched.get(what === "group" ? box : one)?.();
    },
    ground: () => [slider.style["opacity"], slider.style["width"], slider.style["transform"]],
  };
}

describe("the ground under a chosen button", () => {
  // Fails if a group that is shown only later has no ground under its chosen button until one of its
  // buttons is pressed.
  it("placed when the group is shown", (t) => {
    const g = group(t);
    updateSegmentedSlider("x", "#one");
    assert.equal(g.ground()[0], "0");
    g.sized(28);
    assert.deepEqual(g.ground(), ["1", "28px", "translateX(0px)"]);
  });

  // Fails if it keeps the width it had when the window, or the button alone, gets another; if it goes
  // back to the button chosen before; or if each press adds one more that watches.
  it("goes along with the size, under the one chosen last", (t) => {
    const g = group(t);
    g.sized(78);
    updateSegmentedSlider("x", "#one");
    updateSegmentedSlider("x", "#two");
    assert.deepEqual(g.ground(), ["1", "78px", "translateX(78px)"]);
    g.sized(130);
    assert.deepEqual(g.ground(), ["1", "130px", "translateX(130px)"]);
    g.sized(60, "button");
    assert.deepEqual(g.ground(), ["1", "60px", "translateX(60px)"]);
    assert.equal(g.watchers(), 1);
  });
});
