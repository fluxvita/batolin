import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BOARD_FOLLOWED, CHROME_SKIP_REASON, installBrowserSuite } from "./ui-e2e-harness.ts";

describe("batolin ui E2E: decision inbox, For you, Not delivered & Threads", {
  skip: CHROME_SKIP_REASON,
}, () => {
  let demoPort = 0;
  const { openPage, closePage } = installBrowserSuite((port) => {
    demoPort = port;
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
});
