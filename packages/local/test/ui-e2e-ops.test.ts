import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHROME_SKIP_REASON, installBrowserSuite, LOCAL_FOLLOWED } from "./ui-e2e-harness.ts";

describe("batolin ui E2E: 0034 full walk, operations view, log.stats, line lifecycle & hours", {
  skip: CHROME_SKIP_REASON,
}, () => {
  let demoPort = 0;
  const { openPage, closePage } = installBrowserSuite((port) => {
    demoPort = port;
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
});
