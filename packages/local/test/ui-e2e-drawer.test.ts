import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BOARD_FOLLOWED, CHROME_SKIP_REASON, installBrowserSuite } from "./ui-e2e-harness.ts";

describe("batolin ui E2E: seat drawer, transcripts, Markdown, composer & queue drop", {
  skip: CHROME_SKIP_REASON,
}, () => {
  let demoPort = 0;
  const { openPage, closePage } = installBrowserSuite((port) => {
    demoPort = port;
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
});
