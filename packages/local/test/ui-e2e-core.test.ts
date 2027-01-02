import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type CdpSession, CHROME_SKIP_REASON, installBrowserSuite } from "./ui-e2e-harness.ts";

describe("batolin ui E2E: shell, layout, popovers, palette, notifications & overlay", {
  skip: CHROME_SKIP_REASON,
}, () => {
  let demoPort = 0;
  const { openPage, closePage } = installBrowserSuite((port) => {
    demoPort = port;
  });

  it("Overlay (/overlay): 3 tabs (needs/active/all), bead morph, zero console errors", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/overlay`);
    try {
      await cdp.waitFor('document.getElementById("ov-vessel") !== null');
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("ov-tab-review") === null'),
        true,
        "review tab must not exist under 0034 API",
      );
      await cdp.eval('window.__batolinOverlay.onCommand("bead")');
      await cdp.waitFor('document.getElementById("ov-vessel").classList.contains("is-bead")');
      assert.deepEqual(cdp.pageErrors, [], `Overlay page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(
        cdp.consoleErrors,
        [],
        `Overlay console errors: ${cdp.consoleErrors.join("; ")}`,
      );
    } finally {
      await closePage(cdp, targetId);
    }
  });

  // Fails if in a window of some width a button of the page's head, or its status, lies under
  // something or outside, or the head lies over what the views have at their top (#713).
  it("a narrow window: all of the page's head in reach, nothing under it", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && !document.getElementById("for-you-pill").hidden && !document.getElementById("needs-pill").hidden',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor('document.getElementById("line-badges").childElementCount > 0');
      for (const width of [1470, 1100, 1040, 961, 960, 920, 801, 800, 640, 560, 480]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 847,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await cdp.waitFor(`window.innerWidth === ${width}`);
        const bad = await cdp.eval<string[]>(`(() => {
          const out = [];
          const check = (e, name) => {
            const b = e.getBoundingClientRect();
            if (b.width === 0) return;
            const at = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
            if (b.left < 0 || b.right > innerWidth + 0.5) out.push(name + " outside");
            else if (at === null || (at !== e && !e.contains(at))) out.push(name + " covered");
          };
          for (const e of document.querySelectorAll("header.top button, header.top #status")) {
            check(e, e.id || e.dataset.view);
          }
          const status = document.getElementById("status");
          if (status.scrollHeight > status.clientHeight + 1) out.push("status on several lines");
          const head = Math.max(...[...document.querySelectorAll("header.top > *")].map((e) => e.getBoundingClientRect().bottom));
          const under = document.querySelector(".canvas-controls").getBoundingClientRect().top;
          if (under < head) out.push("the board's controls under the head");
          // What comes over the page at a place of its own, below the head.
          for (const id of ["now-receipt", "history-popover", "notify-popover", "bg-popover", "live-nudge-bar"]) {
            const e = document.getElementById(id);
            const was = e.hidden;
            e.hidden = false;
            // Where it comes to rest: some of them drop in from above.
            if (parseFloat(getComputedStyle(e).top) < head) out.push(id + " over the head");
            e.hidden = was;
          }
          const was = [status.className, status.textContent];
          [status.className, status.textContent] = ["conn off", "reconnecting"];
          check(status, "status, not connected,");
          if (parseFloat(getComputedStyle(status).fontSize) === 0) out.push("no word for not connected");
          [status.className, status.textContent] = was;
          return out;
        })()`);
        assert.deepEqual(bad, [], `at ${width} px`);
      }
      assert.deepEqual(cdp.pageErrors, []);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  // Fails if `.triage-dock` lies over `.canvas-float-tr` (lens switch, seat counts, or board
  // controls) or either cannot be seen and clicked at narrower widths (#770).
  it("a narrower window: the triage bar and the board's buttons stay clear of each other (#770)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor(
        '!document.getElementById("triage-dock").hidden && document.querySelectorAll("#canvas-meta .cm-pill").length >= 3',
      );

      for (const width of [1470, 1100, 1020, 900, 850, 800, 640, 480, 420]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 847,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await cdp.waitFor(`window.innerWidth === ${width}`);
        const bad = await cdp.eval<string[]>(`(() => {
          const out = [];
          const pill = document.querySelector("#triage-dock .triage-pill");
          const floatTr = document.querySelector(".canvas-float-tr");
          if (!pill || !floatTr) return ["missing triage-pill or canvas-float-tr"];
          const pb = pill.getBoundingClientRect();
          const fb = floatTr.getBoundingClientRect();
          const overlaps =
            pb.left < fb.right - 0.5 &&
            pb.right > fb.left + 0.5 &&
            pb.top < fb.bottom - 0.5 &&
            pb.bottom > fb.top + 0.5;
          if (overlaps) out.push("triage-pill overlaps canvas-float-tr");

          const checkReachable = (e, name) => {
            if (!e || e.hidden) return;
            const b = e.getBoundingClientRect();
            if (b.width === 0 || b.height === 0) return;
            if (b.left < -0.5 || b.right > innerWidth + 0.5) {
              out.push(name + " outside viewport");
              return;
            }
            const at = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
            if (at === null || (at !== e && !e.contains(at))) {
              out.push(name + " covered");
            }
          };

          checkReachable(pill, "triage-pill");
          for (const e of document.querySelectorAll(
            ".canvas-float-tr button:not([hidden]), #canvas-meta .cm-pill",
          )) {
            checkReachable(e, e.id || e.textContent?.trim() || "float-tr-item");
          }
          return out;
        })()`);
        assert.deepEqual(bad, [], `at ${width} px`);
      }

      // Actually click both `.triage-pill` and single wrench `#lens-perm-btn` at 850 px and 480 px
      for (const width of [850, 480]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 847,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await cdp.waitFor(`window.innerWidth === ${width}`);
        await cdp.clickReal("#lens-perm-btn");
        await cdp.waitFor(
          'document.getElementById("lens-perm-btn").classList.contains("is-on") && document.documentElement.dataset.canvasLens === "perm"',
        );
        await cdp.clickReal("#lens-perm-btn");
        await cdp.waitFor(
          '!document.getElementById("lens-perm-btn").classList.contains("is-on") && document.documentElement.dataset.canvasLens === "flow"',
        );
        await cdp.clickReal("#triage-dock .triage-pill");
        await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") !== null');
        // Board controls remain clickable while `.triage-stack` is expanded and clicking outside dismisses it
        await cdp.clickReal("#ctrl-active-only");
        await cdp.waitFor(
          'document.getElementById("ctrl-active-only").classList.contains("is-on") && !document.getElementById("ctrl-clear-focus").hidden && document.querySelector("#triage-dock .triage-stack") === null',
        );
        await cdp.clickReal("#ctrl-active-only");
        await cdp.waitFor(
          '!document.getElementById("ctrl-active-only").classList.contains("is-on") && document.getElementById("ctrl-clear-focus").hidden',
        );
        await cdp.clickReal("#triage-dock .triage-pill");
        await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") !== null');
        await cdp.clickReal("#triage-dock .triage-pill");
        await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") === null');
      }

      assert.deepEqual(cdp.pageErrors, []);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("shows visible hover tooltips on top and bottom icon buttons and dismisses Needs you / For you on outside clicks and Escape", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && !document.getElementById("for-you-pill").hidden',
      );

      // 1. Hover topbar icon button (`#quiet-toggle-btn`) and move onto its child `<svg>`:
      //    `#ui-tooltip` becomes genuinely opaque (`opacity > 0.9`, `.is-visible`) and stays visible.
      await cdp.hoverForUiTooltip("#quiet-toggle-btn", "Quiet mode (P0 alerts only)", {
        sweepFromEdge: true,
      });
      const topTip = await cdp.eval<{ text: string; above: boolean }>(`(() => {
        const tip = document.getElementById("ui-tooltip");
        return { text: tip.textContent ?? "", above: tip.classList.contains("is-above") };
      })()`);
      assert.equal(topTip.text, "Quiet mode (P0 alerts only)");
      assert.equal(topTip.above, false);

      // 2. Hover canvas zoom button (`#zoom-fit-btn`) and bottom-edge timeline toggle (`#tl-toggle-size`):
      //    bottom-edge control flips above (`.is-above`) within viewport bounds.
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor(
        '!document.getElementById("territory-viewport").hidden && document.querySelector("#territory-graph svg") !== null',
      );
      await cdp.hoverForUiTooltip("#zoom-fit-btn", "Fit to viewport (F)");

      const tlPt = await cdp.hoverForUiTooltip("#tl-toggle-size", "Expand timeline", {
        requireAbove: true,
      });
      const bottomTip = await cdp.eval<{ bottom: number; right: number; vw: number }>(`(() => {
        const r = document.getElementById("ui-tooltip").getBoundingClientRect();
        return { bottom: r.bottom, right: r.right, vw: window.innerWidth };
      })()`);
      assert.ok(
        bottomTip.bottom <= tlPt.top,
        `expected bottom-edge tooltip above button (${bottomTip.bottom} <= ${tlPt.top})`,
      );
      assert.ok(bottomTip.right <= bottomTip.vw, "tooltip must stay within right viewport edge");

      // Move pointer onto blank canvas: hides tooltip and restores `title` attribute.
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 200 });
      await cdp.waitFor('document.getElementById("ui-tooltip").hidden');
      assert.equal(
        await cdp.eval<string>(
          'document.getElementById("tl-toggle-size")?.getAttribute("title") ?? ""',
        ),
        "Expand timeline",
      );

      // 3. Open For you via `#for-you-pill`, toggle closed cleanly via `#for-you-pill` (no double-toggle)
      await cdp.clickReal("#for-you-pill");
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") !== null');
      await cdp.clickReal("#for-you-pill");
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") === null');

      // 4. Re-open, type a reply draft, click empty canvas -> panel collapses; re-open -> draft preserved!
      await cdp.clickReal("#for-you-pill");
      await cdp.waitFor(
        'document.querySelector("#triage-dock .triage-stack") !== null && document.querySelector("#for-you-sec .fy-card button.fy-reply-btn") !== null',
      );
      await cdp.click("#for-you-sec .fy-card button.fy-reply-btn");
      await cdp.waitFor(
        'document.querySelector("#for-you-sec textarea.fy-compose-input") !== null',
      );
      await cdp.eval(`(() => {
        const ta = document.querySelector("#for-you-sec textarea.fy-compose-input");
        ta.value = "Draft kept across outside click";
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);

      // Click empty board canvas area on the right side (clear of cards and `#triage-dock`)
      const blankPt = await cdp.eval<{ x: number; y: number }>(`(() => {
        const vp = document.getElementById("territory-viewport").getBoundingClientRect();
        return { x: Math.round(vp.right - 24), y: Math.round(vp.top + 140) };
      })()`);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...blankPt });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        ...blankPt,
        button: "left",
        clickCount: 1,
      });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        ...blankPt,
        button: "left",
        clickCount: 1,
      });
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") === null');

      await cdp.clickReal("#for-you-pill");
      await cdp.waitFor(
        'document.querySelector("#for-you-sec textarea.fy-compose-input") !== null',
      );
      assert.equal(
        await cdp.eval<string>(
          'document.querySelector("#for-you-sec textarea.fy-compose-input")?.value ?? ""',
        ),
        "Draft kept across outside click",
      );

      // 5. Opening a secondary proposal modal from Needs you and clicking its backdrop keeps `.triage-stack` open underneath
      const hasProposalBtn = await cdp.eval<boolean>(
        'document.querySelector("#triage-dock .tr-gov-card button") !== null',
      );
      if (hasProposalBtn) {
        await cdp.click("#triage-dock .tr-gov-card button");
        await cdp.waitFor('!document.getElementById("proposal-sheet").hidden');
        await cdp.clickReal("#proposal-backdrop");
        await cdp.waitFor('document.getElementById("proposal-sheet").hidden');
        assert.equal(
          await cdp.eval<boolean>('document.querySelector("#triage-dock .triage-stack") !== null'),
          true,
          "dismissing secondary proposal modal must keep For you / Needs you open underneath",
        );
      }

      // 6. Pressing Escape collapses `.triage-stack`
      await cdp.eval(
        'window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))',
      );
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") === null');

      // 7. Clicking a topbar popover (`#notify-toggle-btn`) while For you is open closes `.triage-stack` (mutual exclusion)
      await cdp.clickReal("#for-you-pill");
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") !== null');
      await cdp.clickReal("#notify-toggle-btn");
      await cdp.waitFor(
        '!document.getElementById("notify-popover").hidden && document.querySelector("#triage-dock .triage-stack") === null',
      );

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("plays center-outward unfold and fold animations on For you, New seat, command palette, and popovers", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && document.getElementById("new-seat-btn") !== null && !document.getElementById("for-you-pill").hidden',
      );
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") !== null) {
          document.querySelector("#triage-dock .triage-pill").click();
        }
      })()`);
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") === null');

      // Record real Chromium transitionstart / animationstart events across all target surfaces.
      await cdp.eval(`(() => {
        window.__motionLog = [];
        document.addEventListener("animationstart", (e) => {
          const el = e.target;
          if (!(el instanceof HTMLElement)) return;
          window.__motionLog.push({
            kind: "anim",
            id: el.id || el.className.split(" ")[0] || "",
            name: e.animationName,
          });
        }, true);
        document.addEventListener("transitionstart", (e) => {
          const el = e.target;
          if (!(el instanceof HTMLElement)) return;
          window.__motionLog.push({
            kind: "trans",
            id: el.id || el.className.split(" ")[0] || "",
            prop: e.propertyName,
          });
        }, true);
      })()`);

      // 1. For you / Needs you unfolds horizontally from top-center and folds closed on outside click.
      await cdp.clickReal("#for-you-pill");
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") !== null');
      await cdp.waitFor(
        '(() => { const s = document.querySelector("#triage-dock .triage-stack"); return s !== null && s.getAnimations().every((a) => a.playState !== "running"); })()',
      );
      const triageCheck = await cdp.eval<{
        hasReveal: boolean;
        originCentered: boolean;
        opacity: string;
      }>(`(() => {
        const s = document.querySelector("#triage-dock .triage-stack");
        const cs = getComputedStyle(s);
        const [ox] = cs.transformOrigin.split(" ").map((v) => Number.parseFloat(v));
        const r = s.getBoundingClientRect();
        return {
          hasReveal: window.__motionLog.some((m) => m.kind === "anim" && m.name === "stackReveal"),
          originCentered: Math.abs(ox - r.width / 2) <= 2,
          opacity: cs.opacity,
        };
      })()`);
      assert.equal(
        triageCheck.hasReveal,
        true,
        `Expected stackReveal animation: ${JSON.stringify(triageCheck)}`,
      );
      assert.equal(
        triageCheck.originCentered,
        true,
        `Expected centered transform-origin on .triage-stack: ${JSON.stringify(triageCheck)}`,
      );
      assert.equal(triageCheck.opacity, "1");

      await cdp.clickReal("#for-you-pill");
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") === null');
      const triageClosed = await cdp.eval<boolean>(
        'window.__motionLog.some((m) => m.kind === "anim" && m.name === "stackCollapse")',
      );
      assert.equal(triageClosed, true, "Expected stackCollapse close animation on .triage-stack");

      // 2. New seat sheet runs real CSS transitions on open (proving layout flush before rAF works) and on close.
      await cdp.eval("window.__motionLog = []");
      await cdp.clickReal("#new-seat-btn");
      await cdp.waitFor(
        '!document.getElementById("seat-form-sheet").hidden && document.getElementById("seat-form-sheet").classList.contains("is-open") && document.getElementById("sf-cancel-btn") !== null',
      );
      await cdp.waitFor(
        'document.getElementById("seat-form-sheet").getAnimations().every((a) => a.playState !== "running")',
      );
      const seatFormOpen = await cdp.eval<{
        hadTransform: boolean;
        hadOpacity: boolean;
        originCentered: boolean;
        opacity: string;
      }>(`(() => {
        const s = document.getElementById("seat-form-sheet");
        const cs = getComputedStyle(s);
        const [ox, oy] = cs.transformOrigin.split(" ").map((v) => Number.parseFloat(v));
        const r = s.getBoundingClientRect();
        return {
          hadTransform: window.__motionLog.some((m) => m.kind === "trans" && m.id === "seat-form-sheet" && m.prop === "transform"),
          hadOpacity: window.__motionLog.some((m) => m.kind === "trans" && m.id === "seat-form-sheet" && m.prop === "opacity"),
          originCentered: Math.abs(ox - r.width / 2) <= 2 && Math.abs(oy - r.height / 2) <= 2,
          opacity: cs.opacity,
        };
      })()`);
      assert.equal(
        seatFormOpen.hadTransform,
        true,
        `Expected real transform transition opening New seat: ${JSON.stringify(seatFormOpen)}`,
      );
      assert.equal(
        seatFormOpen.hadOpacity,
        true,
        `Expected real opacity transition opening New seat: ${JSON.stringify(seatFormOpen)}`,
      );
      assert.equal(
        seatFormOpen.originCentered,
        true,
        `Expected centered transform-origin on New seat: ${JSON.stringify(seatFormOpen)}`,
      );
      assert.equal(seatFormOpen.opacity, "1");

      await cdp.eval("window.__motionLog = []");
      await cdp.clickReal("#sf-cancel-btn");
      await cdp.waitFor('document.getElementById("seat-form-sheet").hidden');
      const seatFormClose = await cdp.eval<{ hadTransform: boolean; childCount: number }>(`({
        hadTransform: window.__motionLog.some((m) => m.kind === "trans" && m.id === "seat-form-sheet" && m.prop === "transform"),
        childCount: document.getElementById("seat-form-sheet").children.length,
      })`);
      assert.equal(
        seatFormClose.hadTransform,
        true,
        `Expected smooth reverse transform transition closing New seat: ${JSON.stringify(seatFormClose)}`,
      );
      assert.equal(
        seatFormClose.childCount,
        0,
        "Expected New seat DOM to clear after close transition finishes",
      );

      // 3. Command palette and History popover run real center-outward open animations.
      await cdp.eval("window.__motionLog = []");
      await cdp.clickReal("#quick-dispatch-btn");
      await cdp.waitFor(
        '!document.getElementById("cmd-palette").hidden && document.getElementById("cmd-palette").classList.contains("is-open")',
      );
      await cdp.waitFor(
        'document.getElementById("cmd-palette").getAnimations().every((a) => a.playState !== "running")',
      );
      const palOpen = await cdp.eval<boolean>(
        'window.__motionLog.some((m) => m.kind === "trans" && m.id === "cmd-palette" && m.prop === "transform")',
      );
      assert.equal(palOpen, true, "Expected real transform transition opening command palette");
      await cdp.clickReal("#pal-close-btn");
      await cdp.waitFor('document.getElementById("cmd-palette").hidden');

      await cdp.eval("window.__motionLog = []");
      await cdp.clickReal("#history-toggle-btn");
      await cdp.waitFor(
        '!document.getElementById("history-popover").hidden && window.__motionLog.some((m) => m.kind === "anim" && m.id === "history-popover" && m.name === "popReveal")',
      );
      await cdp.waitFor(
        'document.getElementById("history-popover").getAnimations().every((a) => a.playState !== "running")',
      );
      const histOpen = await cdp.eval<{ hasReveal: boolean; originCentered: boolean }>(`(() => {
        const p = document.getElementById("history-popover");
        const cs = getComputedStyle(p);
        const [ox] = cs.transformOrigin.split(" ").map((v) => Number.parseFloat(v));
        const r = p.getBoundingClientRect();
        return {
          hasReveal: window.__motionLog.some(
            (m) => m.kind === "anim" && m.id === "history-popover" && m.name === "popReveal",
          ),
          originCentered: Math.abs(ox - r.width / 2) <= 2,
        };
      })()`);
      assert.equal(histOpen.hasReveal, true, "Expected popReveal animation on history popover");
      assert.equal(
        histOpen.originCentered,
        true,
        `Expected centered transform-origin on history popover: ${JSON.stringify(histOpen)}`,
      );

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("line menu and avatar customizer open visibly, close first on Escape, and clear with palette", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 860,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor('document.querySelector("#territory-graph .t-avatar-slot") !== null');

      // 1. Header line picker menu opens opaque (opacity === 1) and closes cleanly on Escape
      await cdp.click("#line-picker-btn");
      await cdp.waitFor(
        '(() => { const m = document.getElementById("ui-menu"); return m !== null && !m.hidden && m.classList.contains("is-visible") && Number.parseFloat(getComputedStyle(m).opacity) >= 0.99; })()',
      );
      const headerMenu = await cdp.eval<{
        opacity: number;
        triggerOpen: boolean;
        selectedCount: number;
      }>(`(() => {
        const m = document.getElementById("ui-menu");
        const btn = document.getElementById("line-picker-btn");
        return {
          opacity: Number.parseFloat(getComputedStyle(m).opacity),
          triggerOpen: btn.classList.contains("is-open"),
          selectedCount: m.querySelectorAll(".ui-menu-item.is-selected").length,
        };
      })()`);
      assert.ok(headerMenu.opacity >= 0.99, JSON.stringify(headerMenu));
      assert.equal(headerMenu.triggerOpen, true);
      assert.equal(headerMenu.selectedCount, 1);

      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      });
      await cdp.waitFor(
        'document.getElementById("ui-menu").hidden && !document.getElementById("ui-menu").classList.contains("is-visible") && !document.getElementById("line-picker-btn").classList.contains("is-open")',
      );

      // 2. Palette line picker opens opaque above #cmd-palette; first Escape closes menu only; closing palette closes menu
      await cdp.click("#quick-dispatch-btn");
      await cdp.waitFor(
        '!document.getElementById("cmd-palette").hidden && document.getElementById("cmd-palette").classList.contains("is-open")',
      );
      await cdp.click("#pal-line-btn");
      await cdp.waitFor(
        '(() => { const m = document.getElementById("ui-menu"); return m !== null && !m.hidden && m.classList.contains("is-visible") && Number.parseFloat(getComputedStyle(m).opacity) >= 0.99; })()',
      );
      const palMenu = await cdp.eval<{
        opacity: number;
        triggerOpen: boolean;
        menuZ: number;
        palZ: number;
      }>(`(() => {
        const m = document.getElementById("ui-menu");
        const p = document.getElementById("cmd-palette");
        return {
          opacity: Number.parseFloat(getComputedStyle(m).opacity),
          triggerOpen: document.getElementById("pal-line-btn").classList.contains("is-open"),
          menuZ: Number.parseInt(getComputedStyle(m).zIndex || "0", 10),
          palZ: Number.parseInt(getComputedStyle(p).zIndex || "0", 10),
        };
      })()`);
      assert.ok(palMenu.opacity >= 0.99, JSON.stringify(palMenu));
      assert.equal(palMenu.triggerOpen, true);
      assert.ok(palMenu.menuZ > palMenu.palZ, JSON.stringify(palMenu));

      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      });
      await cdp.waitFor(
        'document.getElementById("ui-menu").hidden && !document.getElementById("pal-line-btn").classList.contains("is-open")',
      );
      assert.equal(
        await cdp.eval<boolean>(
          '!document.getElementById("cmd-palette").hidden && document.getElementById("cmd-palette").classList.contains("is-open")',
        ),
        true,
        "first Escape must close #ui-menu without closing #cmd-palette",
      );

      // Reopen menu inside palette, then close palette via close button -> menu closes too
      await cdp.click("#pal-line-btn");
      await cdp.waitFor(
        '(() => { const m = document.getElementById("ui-menu"); return m !== null && !m.hidden && Number.parseFloat(getComputedStyle(m).opacity) >= 0.99; })()',
      );
      await cdp.click("#pal-close-btn");
      await cdp.waitFor(
        'document.getElementById("cmd-palette").hidden && document.getElementById("ui-menu").hidden && !document.getElementById("pal-line-btn").classList.contains("is-open")',
      );

      // 3. Seat avatar popover opens opaque with styled swatches/chips and closes cleanly on Escape
      await cdp.click("#territory-graph .t-avatar-slot");
      await cdp.waitFor(
        '(() => { const p = document.getElementById("avatar-popover"); return p !== null && !p.hidden && p.classList.contains("is-visible") && Number.parseFloat(getComputedStyle(p).opacity) >= 0.99; })()',
      );
      const avatarState = await cdp.eval<{
        opacity: number;
        triggerOpen: boolean;
        skinCount: number;
        skinWidth: number;
        chipCount: number;
      }>(`(() => {
        const p = document.getElementById("avatar-popover");
        const firstSkin = p.querySelector(".avp-skin");
        const sr = firstSkin ? firstSkin.getBoundingClientRect() : { width: 0 };
        return {
          opacity: Number.parseFloat(getComputedStyle(p).opacity),
          triggerOpen: document.querySelector("#territory-graph .t-avatar-slot")?.classList.contains("is-open") === true,
          skinCount: p.querySelectorAll(".avp-skin").length,
          skinWidth: Math.round(sr.width),
          chipCount: p.querySelectorAll(".avp-chip").length,
        };
      })()`);
      assert.ok(avatarState.opacity >= 0.99, JSON.stringify(avatarState));
      assert.equal(avatarState.triggerOpen, true);
      assert.ok(avatarState.skinCount >= 10, JSON.stringify(avatarState));
      assert.ok(
        avatarState.skinWidth >= 16,
        `avatar skin swatches must have visible size: ${JSON.stringify(avatarState)}`,
      );
      assert.ok(avatarState.chipCount >= 10, JSON.stringify(avatarState));

      // Picking a color updates active swatch; Reset restores defaults
      await cdp.click("#avatar-popover .avp-skin:not(.is-on)");
      await cdp.click("#avatar-popover .avp-reset");

      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      });
      await cdp.waitFor(
        'document.getElementById("avatar-popover").hidden && !document.getElementById("avatar-popover").classList.contains("is-visible") && document.querySelector("#territory-graph .t-avatar-slot.is-open") === null',
      );

      assert.deepEqual(cdp.pageErrors, []);
      assert.deepEqual(cdp.consoleErrors, []);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("renders full-width #cmd-palette search and aligned rows without stale warning/disabled button, and navigates seats and lines with ArrowDown/Up + Enter", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor('document.querySelectorAll("#territory-graph [data-seat]").length >= 1');
      await cdp.click("#quick-dispatch-btn");
      await cdp.waitFor(
        '!document.getElementById("cmd-palette").hidden && document.querySelectorAll("#pal-results .pal-res-row").length >= 3',
      );

      const geom = await cdp.eval<{
        inputWidth: number;
        paletteWidth: number;
        hasDisabledSend: boolean;
        noteHidden: boolean;
        noteText: string;
        rowCount: number;
        minRowWidth: number;
        enterRightSpread: number;
        enterLabels: string[];
        firstActive: boolean;
      }>(`(() => {
        const pal = document.getElementById("cmd-palette");
        const inp = document.getElementById("now-text");
        const noteRow = document.getElementById("now-note-row");
        const note = document.getElementById("now-note");
        const rows = Array.from(document.querySelectorAll("#pal-results .pal-res-row"));
        const enters = Array.from(document.querySelectorAll("#pal-results .pal-row-enter"));
        const enterRights = enters.map((b) => Math.round(b.getBoundingClientRect().right));
        const enterRightSpread =
          enterRights.length > 1 ? Math.max(...enterRights) - Math.min(...enterRights) : 0;
        return {
          inputWidth: Math.round(inp.getBoundingClientRect().width),
          paletteWidth: Math.round(pal.getBoundingClientRect().width),
          hasDisabledSend: document.getElementById("now-send") !== null,
          noteHidden: Boolean(noteRow?.hidden),
          noteText: (note?.textContent ?? "").trim(),
          rowCount: rows.length,
          minRowWidth: Math.min(...rows.map((r) => Math.round(r.getBoundingClientRect().width))),
          enterRightSpread,
          enterLabels: enters.map((b) => (b.textContent ?? "").trim()),
          firstActive: rows[0]?.classList.contains("is-active") === true,
        };
      })()`);

      assert.ok(
        geom.inputWidth >= geom.paletteWidth - 110,
        `search input must span full palette width (input=${geom.inputWidth}, palette=${geom.paletteWidth})`,
      );
      assert.equal(geom.hasDisabledSend, false, "stale disabled #now-send button must be removed");
      assert.equal(geom.noteHidden, true, "note row stays hidden without permanent warning text");
      assert.equal(geom.noteText, "");
      assert.ok(
        geom.minRowWidth >= geom.paletteWidth - 40,
        `every result row must span full width (minRow=${geom.minRowWidth}, palette=${geom.paletteWidth})`,
      );
      assert.ok(
        geom.enterRightSpread <= 2,
        `Enter session buttons must align cleanly along right edge (spread=${geom.enterRightSpread}px)`,
      );
      for (const lbl of geom.enterLabels) {
        assert.equal(lbl, "Enter session");
      }
      assert.equal(geom.firstActive, true, "first palette row starts active for keyboard Enter");

      // ArrowDown / ArrowUp moves active selection cleanly
      await cdp.eval(`(() => {
        const inp = document.getElementById("now-text");
        inp.focus();
        inp.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
      })()`);
      assert.equal(
        await cdp.eval<number>(
          'Number(document.querySelector("#pal-results .pal-res-row.is-active")?.getAttribute("data-pal-idx") ?? -1)',
        ),
        1,
      );
      await cdp.eval(`(() => {
        const inp = document.getElementById("now-text");
        inp.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
      })()`);
      assert.equal(
        await cdp.eval<number>(
          'Number(document.querySelector("#pal-results .pal-res-row.is-active")?.getAttribute("data-pal-idx") ?? -1)',
        ),
        0,
      );

      // Search a line name (`solo-desk`), move to the Lines row, press Enter -> switches line!
      await cdp.eval(`(() => {
        const inp = document.getElementById("now-text");
        inp.value = "solo-desk";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.waitFor('document.querySelector("#pal-results .pal-res-row.is-line") !== null');
      await cdp.eval(`(() => {
        const lineRow = document.querySelector("#pal-results .pal-res-row.is-line");
        const targetIdx = Number(lineRow.getAttribute("data-pal-idx"));
        const inp = document.getElementById("now-text");
        for (let i = 0; i < targetIdx; i += 1) {
          inp.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
        }
        document.getElementById("now-composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      })()`);
      await cdp.waitFor(
        'document.getElementById("cmd-palette").hidden && document.getElementById("line-select").value === "solo-desk"',
      );

      // Search a seat on another line (`orch`) and submit -> switches line and opens Seat Drawer;
      // also verify when viewing `solo-desk` while default line differs (`my-fleet`), only one line
      // carries `current`, the viewed line carries `viewing`, and the default-line button names the line.
      await cdp.click("#quick-dispatch-btn");
      await cdp.waitFor('!document.getElementById("cmd-palette").hidden');
      const diffCheck = await cdp.eval<{
        curBadges: string[];
        viewBadges: string[];
        useBtnText: string;
        useBtnDisabled: boolean;
        useBtnTitle: string;
        enterTitles: string[];
      }>(`(() => {
        const lineRows = Array.from(document.querySelectorAll("#pal-results .pal-res-row.is-line"));
        const curBadges = lineRows
          .filter((r) => r.querySelector(".pal-cur-badge") !== null)
          .map((r) => (r.querySelector(".pal-row-title")?.textContent ?? "").trim());
        const viewBadges = lineRows
          .filter((r) => r.querySelector(".pal-view-badge") !== null)
          .map((r) => (r.querySelector(".pal-row-title")?.textContent ?? "").trim());
        const useBtn = document.getElementById("pal-use-line-btn");
        const enterTitles = Array.from(document.querySelectorAll("#pal-results .pal-row-enter")).map(
          (b) => b.getAttribute("title") ?? "",
        );
        return {
          curBadges,
          viewBadges,
          useBtnText: (useBtn?.textContent ?? "").trim(),
          useBtnDisabled: Boolean(useBtn?.disabled),
          useBtnTitle: useBtn?.getAttribute("title") ?? "",
          enterTitles,
        };
      })()`);
      assert.equal(diffCheck.curBadges.length, 1, "strictly one line is marked current");
      assert.equal(diffCheck.viewBadges.length, 1, "strictly one line is marked viewing");
      assert.ok(
        diffCheck.viewBadges[0]?.includes("solo-desk"),
        `expected solo-desk marked viewing, got ${JSON.stringify(diffCheck.viewBadges)}`,
      );
      assert.equal(
        diffCheck.curBadges[0]?.includes("solo-desk"),
        false,
        "solo-desk must not be marked current while another line is default",
      );
      assert.equal(diffCheck.useBtnText, "Make solo-desk the default line");
      assert.equal(diffCheck.useBtnDisabled, false);
      assert.equal(
        diffCheck.useBtnTitle,
        "Commands without a line in your terminal act on this one",
      );
      for (const title of diffCheck.enterTitles) {
        assert.equal(title, "Open host session in terminal");
      }

      // Click `Make solo-desk the default line` -> updates receipt & disables button, then restore original default line
      const origDefaultLine = await cdp.eval<string>(
        `(() => {
          const opt = Array.from(document.getElementById("line-select").options).find((o) =>
            (o.textContent ?? "").includes("(current)"),
          );
          return opt?.value ?? "default";
        })()`,
      );
      await cdp.click("#pal-use-line-btn");
      await cdp.waitFor(
        'document.getElementById("pal-use-line-btn").disabled && (document.getElementById("pal-use-line-btn").textContent ?? "").trim() === "solo-desk is the default line" && (document.getElementById("now-receipt").textContent ?? "").includes("Made solo-desk the default line")',
      );
      if (origDefaultLine !== "solo-desk") {
        await cdp.chooseLine(origDefaultLine);
        await cdp.waitFor(
          `!document.getElementById("pal-use-line-btn").disabled && (document.getElementById("pal-use-line-btn").textContent ?? "").trim() === ${JSON.stringify(`Make ${origDefaultLine} the default line`)}`,
        );
        await cdp.click("#pal-use-line-btn");
        await cdp.waitFor(
          `document.getElementById("pal-use-line-btn").disabled && (document.getElementById("pal-use-line-btn").textContent ?? "").trim() === ${JSON.stringify(`${origDefaultLine} is the default line`)}`,
        );
      }

      await cdp.eval(`(() => {
        const inp = document.getElementById("now-text");
        inp.value = "orch";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        '(document.querySelector("#pal-results .pal-res-row.is-active")?.textContent ?? "").includes("@orch")',
      );
      await cdp.eval(
        'document.getElementById("now-composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))',
      );
      await cdp.waitFor(
        'document.getElementById("cmd-palette").hidden && !document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("orch")',
      );

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("Signal Bead Lab (/signal-lab): alabaster default, zero borders, zero console errors", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/signal-lab`);
    try {
      await cdp.waitFor('document.getElementById("desktop") !== null');
      assert.equal(
        await cdp.eval<string>('document.getElementById("desktop").dataset.material'),
        "alabaster",
      );
      assert.equal(
        await cdp.eval<string>(
          'getComputedStyle(document.getElementById("drop-shell")).borderTopWidth',
        ),
        "0px",
      );
      await cdp.click("#btn-p1");
      await cdp.waitFor('document.getElementById("morph-svg")?.dataset.phase === "glyph"');
      assert.deepEqual(cdp.pageErrors, [], `Signal lab errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(
        cdp.consoleErrors,
        [],
        `Signal lab console errors: ${cdp.consoleErrors.join("; ")}`,
      );
    } finally {
      await closePage(cdp, targetId);
    }
  });

  // Fails if hub notices (#1004) are not shown across views, auto-dismiss on reload, allow
  // putting away an account-safety notice before opening it with not_you beside it, expose a
  // "Put all away" bulk action, dismiss by anything other than id, fail to show 90-day history,
  // or overflow at 1470px / 420px alongside left_lines and For you.
  it("shows hub notices across views, gates account-safety notices behind open-to-read with not-you beside them, puts away one by id, shows 90d history, and stays overflow-free at 1470px and 420px (#1004)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          window.__noticeDismissCalls = [];
          const origFetch = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            if (typeof init?.body === "string") {
              try {
                const parsed = JSON.parse(init.body);
                if (parsed?.op === "notice.dismiss") {
                  window.__noticeDismissCalls.push(parsed.params);
                }
              } catch {}
            }
            return origFetch(input, init);
          };
          const Real = window.WebSocket;
          window.WebSocket = class extends Real {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "local.follow") window.__localWs = { ws: this, id: m.id };
              } catch {}
              super.send(frame);
            }
          };
          window.__pushLocal = (status) => window.__localWs.ws.dispatchEvent(new MessageEvent("message", {
            data: JSON.stringify({ type: "event", id: window.__localWs.id, event: { status } }),
          }));
        })();`,
      });

      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1470,
        height: 860,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && !document.getElementById("hub-notices").hidden && document.querySelector("#hub-notices .hn-list-toggle") !== null',
      );

      // 1. Visible in Board and Ops; zero "Put all away" button; zero auto-dismiss
      for (const view of ["now", "dev"]) {
        await cdp.click(`button[data-view="${view}"]`);
        await cdp.waitFor(`!document.getElementById("view-${view}").hidden`);
        const vis = await cdp.eval<boolean>(
          '!document.getElementById("hub-notices").hidden && document.getElementById("hub-notices").getBoundingClientRect().height > 20',
        );
        assert.equal(vis, true, `hub notices must stay visible in ${view}`);
      }
      await cdp.click('button[data-view="now"]');
      await cdp.waitFor('!document.getElementById("view-now").hidden');

      await cdp.click("#hub-notices .hn-list-toggle");
      await cdp.waitFor('document.querySelectorAll("#hub-notices .hn-item").length === 2');

      const initialAudit = await cdp.eval<{
        dismissCalls: unknown[];
        hasBulkBtn: boolean;
        secDisabled: boolean;
        secHasFullTextBeforeOpen: boolean;
        infoDisabled: boolean;
      }>(`(() => {
        const box = document.getElementById("hub-notices");
        const sec = box.querySelector('[data-notice-id="hn-demo-1"]');
        const info = box.querySelector('[data-notice-id="hn-demo-2"]');
        return {
          dismissCalls: window.__noticeDismissCalls,
          hasBulkBtn: Array.from(box.querySelectorAll("button")).some((b) =>
            /put all away|dismiss all|clear all/i.test(b.textContent ?? ""),
          ),
          secDisabled: Boolean(sec?.querySelector(".hn-dismiss-btn")?.disabled),
          secHasFullTextBeforeOpen: (sec?.textContent ?? "").includes("alice-studio"),
          infoDisabled: Boolean(info?.querySelector(".hn-dismiss-btn")?.disabled),
        };
      })()`);
      assert.deepEqual(initialAudit.dismissCalls, [], "showing notices must never auto-dismiss");
      assert.equal(initialAudit.hasBulkBtn, false, "must never expose a Put all away button");
      assert.equal(initialAudit.secDisabled, true, "account-safety notice disabled before opening");
      assert.equal(initialAudit.secHasFullTextBeforeOpen, false);
      assert.equal(initialAudit.infoDisabled, false);

      // 1b. Closing the top banner hides it without dismissing and leaves a top-right entry with
      // visible count + account-safety cue; clicking that entry brings the notices back.
      await cdp.click("#hub-notices .hn-collapse-btn");
      await cdp.waitFor(
        'document.getElementById("hub-notices").hidden && !document.getElementById("hub-notices-pill").hidden',
      );
      const pillAudit = await cdp.eval<{
        text: string;
        hasWarn: boolean;
        accountSafety: string | undefined;
        width: number;
        dismissCalls: unknown[];
      }>(`(() => {
        const pill = document.getElementById("hub-notices-pill");
        return {
          text: (pill.textContent ?? "").trim(),
          hasWarn: pill.classList.contains("is-warn"),
          accountSafety: pill.dataset.accountSafety,
          width: pill.getBoundingClientRect().width,
          dismissCalls: window.__noticeDismissCalls,
        };
      })()`);
      assert.equal(pillAudit.text, "2", "reopen button must visibly display waiting count");
      assert.equal(
        pillAudit.hasWarn,
        true,
        "reopen button must visibly mark account-safety notices",
      );
      assert.equal(pillAudit.accountSafety, "1");
      assert.ok(pillAudit.width > 20, "reopen button must be visibly laid out");
      assert.deepEqual(pillAudit.dismissCalls, [], "closing banner must never call notice.dismiss");

      await cdp.click("#hub-notices-pill");
      await cdp.waitFor(
        '!document.getElementById("hub-notices").hidden && document.getElementById("hub-notices-pill").hidden && document.querySelectorAll("#hub-notices .hn-item").length === 2',
      );

      // 2. Reloading the page must NEVER auto-dismiss waiting notices
      await cdp.send("Page.reload", {});
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && !document.getElementById("hub-notices").hidden && document.querySelector("#hub-notices .hn-list-toggle") !== null',
      );
      await cdp.click("#hub-notices .hn-list-toggle");
      await cdp.waitFor('document.querySelectorAll("#hub-notices .hn-item").length === 2');
      assert.deepEqual(
        await cdp.eval<unknown[]>("window.__noticeDismissCalls"),
        [],
        "reload must never auto-dismiss notices",
      );

      // 3. Opening account-safety notice reveals full CLI text + not_you beside it and enables Put away
      await cdp.click('#hub-notices [data-notice-id="hn-demo-1"] .hn-open-btn');
      await cdp.waitFor(
        "document.querySelector('#hub-notices [data-notice-id=\"hn-demo-1\"] .hn-not-you') !== null",
      );
      const openedCheck = await cdp.eval<{
        fullText: string;
        notYouText: string;
        dismissDisabled: boolean;
      }>(`(() => {
        const sec = document.querySelector('#hub-notices [data-notice-id="hn-demo-1"]');
        return {
          fullText: sec.querySelector(".hn-text")?.textContent ?? "",
          notYouText: sec.querySelector(".hn-not-you")?.textContent ?? "",
          dismissDisabled: Boolean(sec.querySelector(".hn-dismiss-btn")?.disabled),
        };
      })()`);
      assert.match(openedCheck.fullText, /device “alice-studio” was registered on your account/);
      assert.match(openedCheck.notYouText, /batolin device list/);
      assert.match(openedCheck.notYouText, /batolin device revoke <name>/);
      assert.equal(openedCheck.dismissDisabled, false);

      // 4. Layout check at BOTH 1470px and 420px alongside left_lines (#1054) and For you (#1056)
      const leftItem = {
        line: "ops-shared",
        owner: "lan:bob",
        at: Math.floor(Date.now() / 1000) - 900,
      };
      await cdp.eval(`window.__pushLocal(${JSON.stringify({ left_lines: [leftItem] })})`);
      await cdp.waitFor('!document.getElementById("ending-lines").hidden');

      for (const width of [1470, 420]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 860,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await cdp.waitFor(`window.innerWidth === ${width}`);
        const layoutIssues = await cdp.eval<string[]>(`(() => {
          const issues = [];
          if (document.documentElement.scrollWidth > window.innerWidth + 1) {
            issues.push("horizontal overflow " + document.documentElement.scrollWidth + " > " + window.innerWidth);
          }
          const hn = document.getElementById("hub-notices").getBoundingClientRect();
          const el = document.getElementById("ending-lines").getBoundingClientRect();
          if (hn.right > window.innerWidth + 1) issues.push("hub-notices right overflow");
          if (hn.bottom > el.top + 1) issues.push("hub-notices overlaps ending-lines");
          for (const node of document.querySelectorAll("#hub-notices .hn-item, #hub-notices .hn-not-you, #hub-notices button")) {
            const r = node.getBoundingClientRect();
            if (r.width > 0 && (r.left < -1 || r.right > window.innerWidth + 1)) {
              issues.push("child overflows viewport: " + node.className);
            }
          }
          return issues;
        })()`);
        assert.deepEqual(layoutIssues, [], `layout issues at ${width}px`);
      }

      // Restore width & clear injected left_lines before dismiss assertions
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 860,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.eval("window.__pushLocal({ left_lines: [] })");
      await cdp.waitFor('document.getElementById("ending-lines").hidden');

      // 5. Put away one at a time by id (never seq)
      await cdp.click('#hub-notices [data-notice-id="hn-demo-1"] .hn-dismiss-btn');
      await cdp.waitFor(
        'document.querySelector(\'#hub-notices [data-notice-id="hn-demo-1"]\') === null && document.querySelectorAll("#hub-notices .hn-item").length === 1',
      );
      assert.deepEqual(await cdp.eval<unknown[]>("window.__noticeDismissCalls"), [
        { ids: ["hn-demo-1"] },
      ]);

      await cdp.click('#hub-notices [data-notice-id="hn-demo-2"] .hn-dismiss-btn');
      await cdp.waitFor('document.getElementById("hub-notices").hidden');
      assert.deepEqual(await cdp.eval<unknown[]>("window.__noticeDismissCalls"), [
        { ids: ["hn-demo-1"] },
        { ids: ["hn-demo-2"] },
      ]);

      // 6. Past 90 days history remains accessible in Ops view even when 0 notices are waiting
      await cdp.click('button[data-view="dev"]');
      await cdp.waitFor(
        '!document.getElementById("view-dev").hidden && !document.getElementById("hub-notices-panel").hidden',
      );
      await cdp.click("#hub-notices-panel .hn-hist-toggle");
      await cdp.waitFor(
        'document.querySelectorAll("#hub-notices-panel .hn-hist-item").length >= 4',
      );
      const historyText = await cdp.eval<string>(
        'document.getElementById("hub-notices-panel")?.textContent ?? ""',
      );
      assert.match(historyText, /alice-studio/);
      assert.match(historyText, /Put away /);
      assert.match(historyText, /Shown /);

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  // Fails if a button's tooltip returns when moving the pointer inside it while its menu or panel
  // is open (covering the first menu item), or fails to return once that menu or panel closes (#1094).
  it("keeps tooltips hidden while a button's menu or panel is open across line menu, popovers, For you, and Threads (#1094)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && !document.getElementById("for-you-pill").hidden',
      );

      const sweepButtonPoints = async (selector: string) => {
        const pts = await cdp.eval<{ x: number; y: number }[]>(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return [];
          const r = el.getBoundingClientRect();
          const y = r.top + r.height / 2;
          return [
            { x: r.left + Math.min(6, r.width * 0.15), y },
            { x: r.left + r.width * 0.5, y },
            { x: r.right - Math.min(6, r.width * 0.15), y },
          ];
        })()`);
        assert.ok(pts.length === 3, `expected visible button bounds for ${selector}`);
        for (const p of pts) {
          await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
        }
      };

      // 1. Line menu (`#line-picker-btn`): hover shows tooltip -> open menu hides it -> moving pointer inside button keeps it hidden -> closing restores tooltip
      await cdp.hoverForUiTooltip("#line-picker-btn", "Switch active line", {
        match: "includes",
        sweepFromEdge: true,
      });

      await cdp.clickReal("#line-picker-btn");
      await cdp.waitFor(
        '!document.getElementById("ui-menu").hidden && document.getElementById("line-picker-btn").getAttribute("aria-expanded") === "true"',
      );
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("ui-tooltip").hidden'),
        true,
        "opening the line menu must hide its tooltip immediately",
      );

      // Move pointer across dot, label, and chevron inside #line-picker-btn while #ui-menu is open
      await sweepButtonPoints("#line-picker-btn");
      await new Promise((r) => setTimeout(r, 120));
      const menuOpenAudit = await cdp.eval<{
        tipHidden: boolean;
        nativeTitle: string | null;
        firstItemClickable: boolean;
      }>(`(() => {
        const tip = document.getElementById("ui-tooltip");
        const btn = document.getElementById("line-picker-btn");
        const first = document.querySelector("#ui-menu .ui-menu-item");
        const fr = first ? first.getBoundingClientRect() : null;
        const hit = fr ? document.elementFromPoint(fr.left + fr.width / 2, fr.top + fr.height / 2) : null;
        return {
          tipHidden: Boolean(tip?.hidden),
          nativeTitle: btn?.getAttribute("title") ?? null,
          firstItemClickable: first !== null && hit !== null && first.contains(hit),
        };
      })()`);
      assert.equal(
        menuOpenAudit.tipHidden,
        true,
        "moving pointer inside #line-picker-btn must not re-show #ui-tooltip over #ui-menu",
      );
      assert.equal(
        menuOpenAudit.nativeTitle,
        null,
        "native title attribute must stay suppressed while pointer rests on expanded button",
      );
      assert.equal(
        menuOpenAudit.firstItemClickable,
        true,
        "first item of #ui-menu must remain unobstructed",
      );

      // Close #ui-menu via Escape, move away and back -> tooltip works again
      await cdp.eval(
        'window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))',
      );
      await cdp.waitFor(
        'document.getElementById("ui-menu").hidden && document.getElementById("line-picker-btn").getAttribute("aria-expanded") === "false"',
      );
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 200 });
      await cdp.hoverForUiTooltip("#line-picker-btn", "Switch active line", {
        match: "includes",
        sweepFromEdge: true,
      });

      // 2. Other buttons that open popovers / panels / drawers: #history-toggle-btn, #for-you-pill, #board-threads-btn
      for (const spec of [
        {
          btn: "#history-toggle-btn",
          openCond: '!document.getElementById("history-popover").hidden',
          closeCond: 'document.getElementById("history-popover").hidden',
        },
        {
          btn: "#for-you-pill",
          openCond: 'document.querySelector("#triage-dock .triage-stack") !== null',
          closeCond: 'document.querySelector("#triage-dock .triage-stack") === null',
        },
        {
          btn: "#board-threads-btn",
          openCond: '!document.getElementById("board-threads-drawer").hidden',
          closeCond: 'document.getElementById("board-threads-drawer").hidden',
        },
      ]) {
        await cdp.clickReal(spec.btn);
        await cdp.waitFor(
          `${spec.openCond} && document.querySelector(${JSON.stringify(spec.btn)})?.getAttribute("aria-expanded") === "true"`,
        );
        await sweepButtonPoints(spec.btn);
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(
          await cdp.eval<boolean>('document.getElementById("ui-tooltip").hidden'),
          true,
          `tooltip must stay hidden while ${spec.btn} panel is open`,
        );
        await cdp.clickReal(spec.btn);
        await cdp.waitFor(
          `${spec.closeCond} && document.querySelector(${JSON.stringify(spec.btn)})?.getAttribute("aria-expanded") === "false"`,
        );
      }

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("prompts once when a seat first needs you with desktop notifications off, remembers dismissal, and shows denied state in Notifications popover (#1199)", async () => {
    const installBoardAndNotifShim = async (
      cdp: CdpSession,
      initialPerm: "default" | "denied",
      nextResult: "granted" | "denied" | "default",
    ) => {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const RealWS = window.WebSocket;
          const RealFetch = window.fetch.bind(window);
          window.__wsInFlight = new Set();
          window.__fetchInFlight = 0;
          window.fetch = (...args) => {
            window.__fetchInFlight += 1;
            return RealFetch(...args).finally(() => {
              window.__fetchInFlight = Math.max(0, window.__fetchInFlight - 1);
            });
          };
          window.WebSocket = class extends RealWS {
            constructor(...args) {
              super(...args);
              this.addEventListener("message", (ev) => {
                try {
                  const d = JSON.parse(ev.data);
                  if (d && d.id !== undefined && (d.ok !== undefined || d.type === "following")) {
                    window.__wsInFlight.delete(d.id);
                  }
                } catch {}
              });
            }
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "board.follow") window.__board = { ws: this, id: m.id };
                if (m.id !== undefined && (m.op !== undefined || m.follow === "board.follow")) {
                  window.__wsInFlight.add(m.id);
                }
              } catch {}
              super.send(frame);
            }
          };
          window.__pushBoard = (event) =>
            window.__board.ws.dispatchEvent(
              new MessageEvent("message", {
                data: JSON.stringify({ type: "event", id: window.__board.id, event }),
              }),
            );
          let perm = ${JSON.stringify(initialPerm)};
          window.__notifReqCalls = 0;
          window.__notifNextResult = ${JSON.stringify(nextResult)};
          class FakeNotification {
            static get permission() {
              return perm;
            }
            static requestPermission() {
              window.__notifReqCalls += 1;
              perm = window.__notifNextResult;
              return Promise.resolve(perm);
            }
            constructor(title, opts) {
              this.title = title;
              this.opts = opts;
            }
            close() {}
          }
          Object.defineProperty(window, "Notification", {
            value: FakeNotification,
            configurable: true,
            writable: true,
          });
        })();`,
      });
    };

    const waitLineSettled = async (cdp: CdpSession) => {
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"api\"]') !== null && window.__wsInFlight.size === 0 && window.__fetchInFlight === 0",
      );
      await cdp.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
      await cdp.waitFor("window.__wsInFlight.size === 0 && window.__fetchInFlight === 0");
      await cdp.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    };

    const pushBlockedSeat = (seat: string, waitingFor: string) => `(() => {
      window.__pushBoard({
        type: "status",
        line: "team-line",
        status: {
          seat: ${JSON.stringify(seat)},
          user: "alice",
          state: "blocked",
          waiting_for: ${JSON.stringify(waitingFor)},
          host: "codex",
          instance: "2.1",
          device_name: "alice-desktop",
          remote_reason: null,
          signals: {
            question: {
              kind: "permission",
              text: ${JSON.stringify(waitingFor)},
              since: "2026-12-30T02:00:00Z",
            },
          },
        },
      });
    })()`;

    // 1. First need -> hint appears -> clicking Turn on notifications requests permission & turns prefs on
    {
      const { cdp, targetId } = await openPage("about:blank");
      try {
        await installBoardAndNotifShim(cdp, "default", "granted");
        await cdp.send("Page.navigate", { url: `http://127.0.0.1:${demoPort}/` });
        await cdp.waitFor(
          'document.getElementById("status")?.classList.contains("on") && window.__board !== undefined && (document.getElementById("line-select")?.options.length ?? 0) > 0',
        );
        await cdp.chooseLine("team-line");
        await waitLineSettled(cdp);
        assert.equal(
          await cdp.eval<boolean>('document.getElementById("desktop-notify-hint").hidden'),
          true,
          "hint stays hidden before something newly needs the person",
        );

        await cdp.eval(pushBlockedSeat("api", "Approve deploy command"));
        await cdp.waitFor('!document.getElementById("desktop-notify-hint").hidden');
        await cdp.screenshot("pr1199-hint-visible");

        // Verify placement below header and zero horizontal overflow at desktop and narrow widths
        for (const width of [1280, 420]) {
          await cdp.send("Emulation.setDeviceMetricsOverride", {
            width,
            height: 860,
            deviceScaleFactor: 2,
            mobile: false,
          });
          await cdp.waitFor(`window.innerWidth === ${width}`);
          const layoutBad = await cdp.eval<string[]>(`(() => {
            const issues = [];
            if (document.documentElement.scrollWidth > window.innerWidth + 1) {
              issues.push("horizontal overflow " + document.documentElement.scrollWidth + " > " + window.innerWidth);
            }
            const headBottom = Math.max(
              ...[...document.querySelectorAll("header.top > *")].map((e) => e.getBoundingClientRect().bottom),
            );
            const hint = document.getElementById("desktop-notify-hint").getBoundingClientRect();
            if (hint.top < headBottom - 1) issues.push("hint overlaps header: " + hint.top + " < " + headBottom);
            if (hint.left < -1 || hint.right > window.innerWidth + 1) issues.push("hint outside viewport");
            return issues;
          })()`);
          assert.deepEqual(layoutBad, [], `hint layout issues at ${width}px`);
        }
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: 1280,
          height: 860,
          deviceScaleFactor: 2,
          mobile: false,
        });

        await cdp.click("#desktop-notify-hint .dnh-enable-btn");
        await cdp.waitFor('document.getElementById("desktop-notify-hint").hidden');
        assert.equal(await cdp.eval<number>("window.__notifReqCalls"), 1);

        // Open Notifications popover: both desktop toggles are now checked & enabled
        await cdp.click("#notify-toggle-btn");
        await cdp.waitFor('!document.getElementById("notify-popover").hidden');
        await cdp.screenshot("pr1199-popover-granted");
        const grantedBoxes = await cdp.eval<{
          desktopChecked: boolean;
          forYouChecked: boolean;
          hasDeniedNote: boolean;
        }>(`({
          desktopChecked: Boolean(document.querySelector('#notify-popover input[data-notify-pref="desktop"]')?.checked),
          forYouChecked: Boolean(document.querySelector('#notify-popover input[data-notify-pref="forYouDesktop"]')?.checked),
          hasDeniedNote: document.querySelector('#notify-popover [data-perm-state="denied"]') !== null,
        })`);
        assert.deepEqual(grantedBoxes, {
          desktopChecked: true,
          forYouChecked: true,
          hasDeniedNote: false,
        });

        // Another fresh alert does not re-show the hint
        await cdp.eval(pushBlockedSeat("worker", "Confirm rollback"));
        await cdp.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
        assert.equal(
          await cdp.eval<boolean>('document.getElementById("desktop-notify-hint").hidden'),
          true,
        );
        assert.deepEqual(cdp.pageErrors, []);
        assert.deepEqual(cdp.consoleErrors, []);
      } finally {
        await closePage(cdp, targetId);
      }
    }

    // 2. Dismiss persists across further alerts and tab reload
    {
      const { cdp, targetId } = await openPage("about:blank");
      try {
        await installBoardAndNotifShim(cdp, "default", "granted");
        await cdp.send("Page.navigate", { url: `http://127.0.0.1:${demoPort}/` });
        await cdp.waitFor(
          'document.getElementById("status")?.classList.contains("on") && window.__board !== undefined && (document.getElementById("line-select")?.options.length ?? 0) > 0',
        );
        await cdp.chooseLine("team-line");
        await waitLineSettled(cdp);

        await cdp.eval(pushBlockedSeat("api", "Need review"));
        await cdp.waitFor('!document.getElementById("desktop-notify-hint").hidden');
        await cdp.click("#desktop-notify-hint .dnh-dismiss-btn");
        await cdp.waitFor('document.getElementById("desktop-notify-hint").hidden');

        await cdp.eval(pushBlockedSeat("worker", "Second blocker"));
        await cdp.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
        assert.equal(
          await cdp.eval<boolean>('document.getElementById("desktop-notify-hint").hidden'),
          true,
          "dismissed hint must not reappear on subsequent alerts",
        );

        await cdp.send("Page.reload", {});
        await cdp.waitFor(
          'document.getElementById("status")?.classList.contains("on") && window.__board !== undefined && (document.getElementById("line-select")?.options.length ?? 0) > 0',
        );
        await cdp.chooseLine("team-line");
        await waitLineSettled(cdp);
        await cdp.eval(pushBlockedSeat("api", "Post-reload blocker"));
        await cdp.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
        assert.equal(
          await cdp.eval<boolean>('document.getElementById("desktop-notify-hint").hidden'),
          true,
          "dismissed hint must stay dismissed across reloads in this tab",
        );
        assert.deepEqual(cdp.pageErrors, []);
        assert.deepEqual(cdp.consoleErrors, []);
      } finally {
        await closePage(cdp, targetId);
      }
    }

    // 3. Browser refused permission: no one-time hint, and Notifications popover clearly shows blocked state
    {
      const { cdp, targetId } = await openPage("about:blank");
      try {
        await installBoardAndNotifShim(cdp, "denied", "denied");
        await cdp.send("Page.navigate", { url: `http://127.0.0.1:${demoPort}/` });
        await cdp.waitFor(
          'document.getElementById("status")?.classList.contains("on") && window.__board !== undefined && (document.getElementById("line-select")?.options.length ?? 0) > 0',
        );
        await cdp.chooseLine("team-line");
        await waitLineSettled(cdp);
        await cdp.eval(pushBlockedSeat("api", "Blocked while permission denied"));
        await cdp.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
        assert.equal(
          await cdp.eval<boolean>('document.getElementById("desktop-notify-hint").hidden'),
          true,
          "hint must not show when browser already refused notifications",
        );

        await cdp.click("#notify-toggle-btn");
        await cdp.waitFor('!document.getElementById("notify-popover").hidden');
        await cdp.screenshot("pr1199-popover-denied");
        const deniedAudit = await cdp.eval<{
          noteText: string;
          desktopDisabled: boolean;
          desktopChecked: boolean;
          forYouDisabled: boolean;
          forYouChecked: boolean;
          overflow: boolean;
        }>(`(() => {
          const d = document.querySelector('#notify-popover input[data-notify-pref="desktop"]');
          const fy = document.querySelector('#notify-popover input[data-notify-pref="forYouDesktop"]');
          const note = document.querySelector('#notify-popover [data-perm-state="denied"]');
          return {
            noteText: note?.textContent ?? "",
            desktopDisabled: Boolean(d?.disabled),
            desktopChecked: Boolean(d?.checked),
            forYouDisabled: Boolean(fy?.disabled),
            forYouChecked: Boolean(fy?.checked),
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          };
        })()`);
        assert.match(deniedAudit.noteText, /blocked notifications/i);
        assert.match(deniedAudit.noteText, /site settings/i);
        assert.equal(deniedAudit.desktopDisabled, true);
        assert.equal(deniedAudit.desktopChecked, false);
        assert.equal(deniedAudit.forYouDisabled, true);
        assert.equal(deniedAudit.forYouChecked, false);
        assert.equal(deniedAudit.overflow, false);
        assert.deepEqual(cdp.pageErrors, []);
        assert.deepEqual(cdp.consoleErrors, []);
      } finally {
        await closePage(cdp, targetId);
      }
    }

    // 4. Live denial when ticking desktop checkbox in #notify-popover immediately reflects blocked state
    {
      const { cdp, targetId } = await openPage("about:blank");
      try {
        await installBoardAndNotifShim(cdp, "default", "denied");
        await cdp.send("Page.navigate", { url: `http://127.0.0.1:${demoPort}/` });
        await cdp.waitFor(
          'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
        );
        await cdp.click("#notify-toggle-btn");
        await cdp.waitFor('!document.getElementById("notify-popover").hidden');
        await cdp.click('#notify-popover input[data-notify-pref="desktop"]');
        await cdp.waitFor(
          "document.querySelector('#notify-popover [data-perm-state=\"denied\"]') !== null",
        );
        const liveDenied = await cdp.eval<{
          calls: number;
          desktopDisabled: boolean;
          desktopChecked: boolean;
        }>(`({
          calls: window.__notifReqCalls,
          desktopDisabled: Boolean(document.querySelector('#notify-popover input[data-notify-pref="desktop"]')?.disabled),
          desktopChecked: Boolean(document.querySelector('#notify-popover input[data-notify-pref="desktop"]')?.checked),
        })`);
        assert.deepEqual(liveDenied, {
          calls: 1,
          desktopDisabled: true,
          desktopChecked: false,
        });
        assert.deepEqual(cdp.pageErrors, []);
        assert.deepEqual(cdp.consoleErrors, []);
      } finally {
        await closePage(cdp, targetId);
      }
    }
  });
});
