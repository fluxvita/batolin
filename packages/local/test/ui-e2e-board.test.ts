import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BOARD_FOLLOWED,
  type CdpSession,
  CHROME_SKIP_REASON,
  installBrowserSuite,
  LOCAL_FOLLOWED,
} from "./ui-e2e-harness.ts";

describe("batolin ui E2E: overview islands, board canvas, pools, edges & context bars", {
  skip: CHROME_SKIP_REASON,
}, () => {
  let demoPort = 0;
  const { openPage, closePage } = installBrowserSuite((port) => {
    demoPort = port;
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
});
