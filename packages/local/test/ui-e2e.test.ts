// Zero-dependency headless Chromium CDP end-to-end regression test suite for batolin ui.
// Boots real `ui-demo.ts` (real UiServer + strict CSP + one-time tokens) and drives a real
// Chromium instance via Node 24's built-in WebSocket + DevTools Protocol:
//   - Zero console errors, zero uncaught exceptions, zero CSP violations across /, /overlay, /signal-lab
//   - Entry Desk, mutual-exclusion topbar popovers, outside-click dismissal, ⌘. canvas switch
//   - Rapid Triage Queue (1/2 -> ArrowRight -> Space -> 1-click -> ⌘Z Undo -> Snooze -> Restore)
//   - Review & Reject Inbox (✓ 验收 -> inline reject + history audit + 1-click accept undo)
//   - Seat Drawer Self-Heal (Handover + Interrupt) & 0036 read-only transcript
//   - Overlay (/overlay): borderless Frosted Alabaster bead, morph ring opacity=0, P0/Done,
//     Drop-to-Dispatch payload attach tray, 4th Review tab, and tight Decision Sheet container
//   - Signal Bead Lab (/signal-lab): alabaster default, zero-border verification
//
// Set `E2E_SCREENSHOT_DIR=/path` to dump visual QA PNG screenshots for every major state.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

/** Finds an installed Chromium / Chrome binary on macOS or Linux without extra npm packages. */
function findChromiumBinary(): string | null {
  const candidates: string[] = [];
  if (process.env["CHROME_BIN"]) candidates.push(process.env["CHROME_BIN"]);

  const pwCache = join(homedir(), "Library", "Caches", "ms-playwright");
  if (existsSync(pwCache)) {
    for (const dir of readdirSync(pwCache).sort().reverse()) {
      if (dir.startsWith("chromium-")) {
        candidates.push(
          join(
            pwCache,
            dir,
            "chrome-mac-arm64",
            "Google Chrome for Testing.app",
            "Contents",
            "MacOS",
            "Google Chrome for Testing",
          ),
          join(
            pwCache,
            dir,
            "chrome-mac",
            "Google Chrome for Testing.app",
            "Contents",
            "MacOS",
            "Google Chrome for Testing",
          ),
          join(pwCache, dir, "chrome-linux", "chrome"),
        );
      }
    }
  }
  candidates.push(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  );
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error("no port")));
      }
    });
    srv.on("error", reject);
  });
}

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
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 1360,
      height: 860,
      deviceScaleFactor: 2,
      mobile: false,
    });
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

  async navigate(url: string): Promise<void> {
    await this.send("Page.navigate", { url });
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

  /** Dispatches real Chromium pointer/mouse events at the element's center (required for SVG drag/click physics). */
  async clickReal(selector: string): Promise<void> {
    const pt = await this.eval<{ x: number; y: number } | null>(`(() => {
      const n = document.querySelector(${JSON.stringify(selector)});
      if (!n) return null;
      const r = n.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    assert.ok(pt !== null, `clickReal target not visible: ${selector}`);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: pt.x,
      y: pt.y,
      button: "left",
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: pt.x,
      y: pt.y,
      button: "left",
      clickCount: 1,
    });
  }

  async pressKey(key: string, opts: { metaKey?: boolean; code?: string } = {}): Promise<void> {
    await this.eval(`(() => {
      const target = document.activeElement || document.body;
      const ev = new KeyboardEvent("keydown", {
        key: ${JSON.stringify(key)},
        code: ${JSON.stringify(opts.code ?? "")},
        metaKey: ${Boolean(opts.metaKey)},
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(ev);
    })()`);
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

const CHROME_BIN = findChromiumBinary();

describe("batolin ui: headless Chromium E2E regression suite", {
  skip: CHROME_BIN === null,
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
    demoPort = await getFreePort();
    cdpPort = await getFreePort();
    userDataDir = mkdtempSync(join(tmpdir(), "batolin-e2e-chrome-"));

    if (CHROME_BIN === null) throw new Error("No Chromium binary found");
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
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--window-size=1360,860",
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    await Promise.all([
      waitForHttp(`http://127.0.0.1:${demoPort}/signal-lab`, 15_000),
      waitForHttp(`http://127.0.0.1:${cdpPort}/json/version`, 20_000),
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

  it("Web App: popovers mutual exclusion, outside click, Rapid Triage 1/2 + ⌘Z Undo + Snooze, Review & Reject, Self-Heal", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/`);
    try {
      await cdp.waitFor(
        'document.getElementById("status")?.classList.contains("on") && document.getElementById("line-select")?.options.length > 0',
      );
      // Wait for demo `my-fleet` snapshot and top pills
      await cdp.waitFor('!document.getElementById("needs-pill")?.hidden');
      await cdp.waitFor('!document.getElementById("review-pill")?.hidden');
      await cdp.screenshot("01-entry-desk");

      // 1. Topbar popover mutual exclusion + outside click dismissal
      await cdp.click("#notify-toggle-btn");
      await cdp.waitFor('!document.getElementById("notify-popover").hidden');
      await cdp.click("#review-pill");
      await cdp.waitFor('!document.getElementById("review-popover").hidden');
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("notify-popover").hidden'),
        true,
        "opening review popover auto-closes notify popover",
      );
      await cdp.screenshot("02-review-popover");

      // Test Review & Reject inline flow + 1-click accept undo + audit history entry
      const rvText = await cdp.eval<string>(
        'document.getElementById("review-popover").textContent',
      );
      assert.ok(rvText.includes("24/24 pass"), "review card displays test checks badge");
      assert.ok(rvText.includes("perf/wait-latency"), "review card displays git branch");

      // Click `✓ 认可归档` -> 4s Undo toast -> `⌘Z` restores item cleanly
      await cdp.click("#review-popover .ov-pill-act.is-ok");
      await cdp.waitFor('!document.getElementById("undo-toast").hidden');
      await cdp.pressKey("z", { metaKey: true });
      await cdp.waitFor('document.getElementById("undo-toast").hidden');

      // Click inline `打回重做` -> fill reason -> submit -> verify recorded in History popover
      await cdp.click("#review-popover .rv-card .btn-subtle");
      await cdp.waitFor('document.querySelector("#review-popover .rv-reject-input") !== null');
      await cdp.eval(`(() => {
        const inp = document.querySelector("#review-popover .rv-reject-input");
        inp.value = "请补一条高并发边界回归用例";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.click("#review-popover .rv-reject-form .ov-pill-act.is-red");
      await cdp.waitFor('document.querySelector("#review-popover .rv-reject-form") === null');

      // Open history popover -> auto-closes review popover and displays the `打回` entry
      await cdp.click("#history-toggle-btn");
      await cdp.waitFor('!document.getElementById("history-popover").hidden');
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("review-popover").hidden'),
        true,
        "opening history popover auto-closes review popover",
      );
      const histText = await cdp.eval<string>(
        'document.getElementById("history-popover").textContent',
      );
      assert.ok(histText.includes("打回"), `history popover should log reject action: ${histText}`);

      // Click outside -> closes history popover cleanly
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: 32,
        y: 420,
        button: "left",
        clickCount: 1,
      });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: 32,
        y: 420,
        button: "left",
        clickCount: 1,
      });
      await cdp.waitFor('document.getElementById("history-popover").hidden');

      // 2. Switch to rich `my-fleet` line -> enters Spatial Canvas with 8+ seats
      await cdp.eval(`(() => {
        const sel = document.getElementById("line-select");
        sel.value = "my-fleet";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await cdp.waitFor('!document.getElementById("territory-viewport").hidden');
      await cdp.waitFor('document.querySelectorAll("#territory-graph [data-seat]").length >= 5');
      await new Promise((r) => setTimeout(r, 280));
      await cdp.screenshot("03-spatial-canvas");

      // 3. Rapid Triage Queue (连拍 1 / 2 -> ArrowRight -> Space -> 1-click -> ⌘Z Undo -> Snooze -> Restore)
      await cdp.click("#needs-pill");
      await cdp.waitFor('!document.getElementById("triage-dock").hidden');
      // Open multi-option decision sheet by clicking real SVG seat `@ios`
      await cdp.clickReal('#territory-graph [data-seat="ios"]');
      await cdp.waitFor('!document.getElementById("seat-drawer").hidden');
      await cdp.click("#drawer-question-sec .btn-subtle");
      await cdp.waitFor('!document.getElementById("proposal-sheet").hidden');
      const railTxt = await cdp.eval<string>(
        'document.querySelector(".dec-queue-rail")?.textContent ?? ""',
      );
      const qMatch = /连拍 (\d+) \/ (\d+)/.exec(railTxt);
      assert.ok(qMatch !== null, `expected Rapid Triage counter, got: ${railTxt}`);
      const startIdx = Number(qMatch[1]);
      const totalQueue = Number(qMatch[2]);
      assert.ok(totalQueue >= 2, `expected >= 2 queued decisions, got ${totalQueue}`);
      await cdp.screenshot("04-rapid-triage-sheet");

      // Step right -> advances to next card in Rapid Triage queue
      const expectedNext = (startIdx % totalQueue) + 1;
      await cdp.pressKey("ArrowRight");
      await cdp.waitFor(
        `(document.querySelector(".dec-queue-rail")?.textContent ?? "").includes("连拍 ${expectedNext} / ${totalQueue}")`,
      );

      // Press Space -> expands context box
      await cdp.pressKey(" ");
      assert.equal(
        await cdp.eval<boolean>('Boolean(document.querySelector(".dec-ctx-box.is-expanded"))'),
        true,
        "Space toggles expanded context evidence",
      );

      // Press 1 -> 1-click execution + Undo toast (above backdrop & centered!) + auto-advances!
      await cdp.pressKey("1");
      await cdp.waitFor('!document.getElementById("undo-toast").hidden');
      await cdp.waitFor('!document.getElementById("proposal-sheet").hidden');
      await new Promise((r) => setTimeout(r, 240));
      const undoGeo = await cdp.eval<{
        z: number;
        backdropZ: number;
        centerDelta: number;
      }>(`(() => {
        const u = document.getElementById("undo-toast");
        const b = document.getElementById("proposal-backdrop");
        const r = u.getBoundingClientRect();
        return {
          z: Number(getComputedStyle(u).zIndex) || 0,
          backdropZ: Number(getComputedStyle(b).zIndex) || 0,
          centerDelta: Math.abs(r.left + r.width / 2 - window.innerWidth / 2),
        };
      })()`);
      assert.ok(
        undoGeo.z > undoGeo.backdropZ,
        `undo-toast z-index (${undoGeo.z}) must sit above proposal-backdrop (${undoGeo.backdropZ})`,
      );
      assert.ok(
        undoGeo.centerDelta <= 4,
        `undo-toast must be horizontally centered, delta=${undoGeo.centerDelta}`,
      );
      await cdp.screenshot("05-rapid-triage-undo-toast");

      // Press ⌘Z -> cancels pending undo & restores full queue
      await cdp.pressKey("z", { metaKey: true });
      await cdp.waitFor('document.getElementById("undo-toast").hidden');
      await cdp.waitFor(
        `(document.querySelector(".dec-queue-rail")?.textContent ?? "").includes(" / ${totalQueue}")`,
      );

      // Test Snooze (S) -> removes 1 card from queue, then Restore from History popover
      await cdp.click('[data-dec-snooze="1"]');
      await cdp.waitFor('!document.getElementById("undo-toast").hidden');
      await cdp.click("#proposal-sheet .prop-head .ic-btn");
      await cdp.waitFor('document.getElementById("proposal-sheet").hidden');
      await cdp.click("#history-toggle-btn");
      await cdp.waitFor('!document.getElementById("history-popover").hidden');
      assert.equal(
        await cdp.eval<boolean>('Boolean(document.querySelector(".hist-snooze-bar"))'),
        true,
        "history popover shows active snooze restore bar",
      );
      await cdp.click(".hist-snooze-bar button");
      await cdp.click("#history-popover .ic-btn");

      // Close `@ios` drawer and collapse triage dock panel cleanly before clicking `@build`
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');
      if (
        await cdp.eval<boolean>('document.querySelector("#triage-dock .triage-panel") !== null')
      ) {
        await cdp.click("#needs-pill");
        await cdp.waitFor('document.querySelector("#triage-dock .triage-panel") === null');
      }

      // 4. Seat Drawer Self-Heal on high-context working `@build` seat (83% critical)
      await cdp.clickReal('#territory-graph [data-seat="build"]');
      await cdp.waitFor(
        '!document.getElementById("seat-drawer").hidden && (document.getElementById("drawer-seat-name")?.textContent ?? "").includes("build")',
      );
      assert.equal(
        await cdp.eval<boolean>(
          "Boolean(document.querySelector('[data-heal-action=\"handover\"]'))",
        ),
        true,
        "high-context seat shows Context Handover button",
      );
      assert.equal(
        await cdp.eval<boolean>(
          "Boolean(document.querySelector('[data-heal-action=\"interrupt\"]'))",
        ),
        true,
        "working seat shows One-Click Brake button",
      );
      const healLayout = await cdp.eval<{
        dhH: number;
        dhBottom: number;
        healTop: number;
      }>(`(() => {
        const dh = document.querySelector("#drawer-health-sec .dh-left")?.getBoundingClientRect();
        const hb = document.querySelector("#drawer-health-sec .sd-heal-bar")?.getBoundingClientRect();
        return { dhH: dh?.height ?? 999, dhBottom: dh?.bottom ?? 999, healTop: hb?.top ?? 0 };
      })()`);
      assert.ok(
        healLayout.dhH <= 28,
        `context health row must stay single-line, got ${healLayout.dhH}px`,
      );
      assert.ok(
        healLayout.healTop >= healLayout.dhBottom - 1,
        `self-heal bar must stack cleanly below health meter (${healLayout.healTop} vs ${healLayout.dhBottom})`,
      );
      await new Promise((r) => setTimeout(r, 280));
      await cdp.screenshot("06-seat-drawer-self-heal");

      // Trigger Context Handover -> 4s Undo buffer appears, then cancel cleanly with ⌘Z
      await cdp.click('[data-heal-action="handover"]');
      await cdp.waitFor('!document.getElementById("undo-toast").hidden');
      await cdp.pressKey("z", { metaKey: true });
      await cdp.waitFor('document.getElementById("undo-toast").hidden');

      // Switch to 0036 Transcript tab
      await cdp.click("#drawer-tab-transcript");
      await cdp.waitFor('!document.getElementById("drawer-transcript-pane").hidden');

      // Close Seat Drawer cleanly
      await cdp.click("#drawer-close");
      await cdp.waitFor('document.getElementById("seat-drawer").hidden');

      // 5. Permission Lens (`P`) & Orbital Cosmos (`G`)
      await cdp.click("#lens-perm-btn");
      await cdp.waitFor('!document.getElementById("perm-inspector").hidden');
      await cdp.click("#lens-flow-btn");
      await cdp.click("#overview-toggle-btn");
      await cdp.waitFor('!document.getElementById("constellation-view").hidden');
      await cdp.screenshot("07-orbital-cosmos");
      await cdp.click("#const-exit-btn");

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

  it("Overlay (/overlay): borderless Frosted Alabaster bead, morph ring=0, Drop Zone, attach tray, 4-tab Review & tight Decision Sheet", async () => {
    const { cdp, targetId } = await openPage(`http://127.0.0.1:${demoPort}/overlay`);
    try {
      await cdp.waitFor('document.getElementById("ov-vessel") !== null');
      await cdp.waitFor('document.getElementById("ov-tab-review") !== null');
      await cdp.waitFor(
        'Number(document.querySelector("#ov-tab-needs .ov-tab-cnt")?.textContent || "0") >= 2',
      );
      await cdp.screenshot("08-overlay-l2-expanded");

      // Switch to L0.5 Frosted Alabaster bead and verify ZERO borders & morph ring opacity=0
      await cdp.eval('window.__batolinOverlay.onCommand("bead")');
      await cdp.waitFor('document.getElementById("ov-vessel").classList.contains("is-bead")');
      await cdp.waitFor('document.getElementById("ov-morph-svg")?.dataset.phase === "glyph"');
      await new Promise((r) => setTimeout(r, 340));

      const beadMetrics = await cdp.eval<{
        borderTop: string;
        ringOpacity: string;
        width: number;
        height: number;
      }>(`(() => {
        const v = document.getElementById("ov-vessel");
        const ring = document.getElementById("ov-m-ring");
        const vs = getComputedStyle(v);
        const rs = getComputedStyle(ring);
        return {
          borderTop: vs.borderTopWidth,
          ringOpacity: rs.opacity,
          width: v.offsetWidth,
          height: v.offsetHeight,
        };
      })()`);
      assert.equal(beadMetrics.borderTop, "0px", "Frosted Alabaster bead must have zero border");
      assert.equal(
        beadMetrics.ringOpacity,
        "0",
        "Outer ring must dissolve to opacity 0 once ? forms",
      );
      assert.ok(
        beadMetrics.width === 44 || beadMetrics.width === 60,
        `unexpected bead width: ${beadMetrics.width}`,
      );
      assert.equal(beadMetrics.height, 36);
      await cdp.screenshot("09-overlay-frosted-bead");

      // Test Magnetic Drop-to-Dispatch hover + drop payload attach tray
      await cdp.eval("window.__batolinOverlay.onDropHover(true)");
      await cdp.waitFor('document.getElementById("ov-vessel").classList.contains("is-drop")');
      await new Promise((r) => setTimeout(r, 520));
      await cdp.screenshot("10-overlay-drop-zone");

      await cdp.eval(
        'window.__batolinOverlay.onDropPayload({ files: [{ name: "crash.png", path: "/tmp/crash.png", isImage: true }], text: "排查报错截图" })',
      );
      await cdp.waitFor('document.getElementById("ov-vessel").classList.contains("is-expanded")');
      await cdp.waitFor('!document.getElementById("ov-attach-tray").hidden');
      await new Promise((r) => setTimeout(r, 640));
      const trayTxt = await cdp.eval<string>(
        'document.getElementById("ov-attach-tray").textContent',
      );
      assert.ok(trayTxt.includes("crash.png"), "overlay attach tray shows dropped file");
      assert.equal(
        await cdp.eval<boolean>('document.getElementById("ov-quick-send").hidden'),
        false,
        "quick-send button enables with dropped attachment",
      );
      await cdp.screenshot("11-overlay-attach-tray");

      // Test 4th Review Tab inside Overlay L2 (wait for 380ms slider slide & verify solid emerald pill)
      await cdp.click("#ov-tab-review");
      await cdp.waitFor('document.querySelectorAll("#ov-list .ov-row.is-review").length >= 1');
      await new Promise((r) => setTimeout(r, 420));
      const sliderMetrics = await cdp.eval<{ cls: string; x: number; bg: string }>(`(() => {
        const s = document.getElementById("ov-tab-slider");
        const m = new DOMMatrixReadOnly(getComputedStyle(s).transform);
        return { cls: s.className, x: m.m41, bg: getComputedStyle(s).backgroundColor };
      })()`);
      assert.ok(
        sliderMetrics.cls.includes("is-ok"),
        `review tab slider should have is-ok class, got: ${sliderMetrics.cls}`,
      );
      assert.ok(
        sliderMetrics.x >= 40,
        `review tab slider should translate right, got x=${sliderMetrics.x}`,
      );
      await cdp.screenshot("12-overlay-review-tab");

      // Open Multi-Option Decision Sheet inside Overlay -> verify pinned header, zero clipping & single-active hover
      await cdp.click("#ov-tab-needs");
      await cdp.waitFor('document.querySelectorAll("#ov-list .ov-row").length >= 4');
      await cdp.eval(`(() => {
        const rows = [...document.querySelectorAll("#ov-list .ov-row")];
        const multi = rows.find((r) => (r.textContent || "").includes("@api") || (r.textContent || "").includes("@ios"));
        const btn = multi?.querySelector("[data-ov-primary='1']") || document.querySelector("#ov-list .ov-row [data-ov-primary='1']");
        btn?.click();
      })()`);
      await cdp.waitFor('!document.getElementById("proposal-sheet").hidden');
      await new Promise((r) => setTimeout(r, 240));
      const sheetCheck = await cdp.eval<{
        sheetW: number;
        sheetH: number;
        headTop: number;
        closeTop: number;
        vesselOpacity: string;
        optCount: number;
      }>(`(() => {
        const s = document.getElementById("proposal-sheet");
        const v = document.getElementById("ov-vessel");
        const head = s.querySelector(".prop-head")?.getBoundingClientRect();
        const closeBtn = s.querySelector(".prop-head .ic-btn")?.getBoundingClientRect();
        return {
          sheetW: s.offsetWidth,
          sheetH: s.offsetHeight,
          headTop: head?.top ?? -1,
          closeTop: closeBtn?.top ?? -1,
          vesselOpacity: getComputedStyle(v).opacity,
          optCount: s.querySelectorAll(".dec-opt-card").length,
        };
      })()`);
      assert.ok(
        sheetCheck.sheetW <= 580 && sheetCheck.sheetW >= 400,
        `tight sheet width: ${sheetCheck.sheetW}`,
      );
      assert.ok(
        sheetCheck.headTop >= 0,
        `sheet header must never clip off top: ${sheetCheck.headTop}`,
      );
      assert.ok(sheetCheck.closeTop >= 0, `close button must stay visible: ${sheetCheck.closeTop}`);
      assert.equal(
        sheetCheck.vesselOpacity,
        "0",
        "vessel hides cleanly behind overlay decision sheet",
      );
      if (sheetCheck.optCount >= 3) {
        // Hover option 3 -> strictly 1 option should hold `.is-picked` (zero double-selection!)
        const opt3 = await cdp.eval<{ x: number; y: number } | null>(`(() => {
          const el = document.querySelectorAll("#proposal-sheet .dec-opt-card")[2];
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        if (opt3 !== null) {
          await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: opt3.x, y: opt3.y });
          await new Promise((r) => setTimeout(r, 120));
          const pickedCount = await cdp.eval<number>(
            'document.querySelectorAll("#proposal-sheet .dec-opt-card.is-picked").length',
          );
          assert.equal(pickedCount, 1, "hovering option 3 must leave strictly 1 active option");
        }
      }
      await cdp.screenshot("13-overlay-decision-sheet");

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
});
