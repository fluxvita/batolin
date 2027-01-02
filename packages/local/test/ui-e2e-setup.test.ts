import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { joinPageOf } from "../src/cli/join-page-text.ts";
import { setupPageOf } from "../src/cli/setup-page-text.ts";
import type { Ask } from "../src/cloud/admission-wait.ts";
import { JoinAsks } from "../src/local/join-asks.ts";
import { SETUP_AGAIN_MS, SetupAsks } from "../src/local/setup-asks.ts";
import { readInvite, writeInvite } from "../src/protocol/admission.ts";
import { joinAssets } from "../src/ui/join-page/assets.ts";
import { setupAssets } from "../src/ui/setup-page/assets.ts";
import { CHROME_SKIP_REASON, installBrowserSuite } from "./ui-e2e-harness.ts";

describe("batolin ui E2E: invitation/join, post-setup passkey, seat form & rebind", {
  skip: CHROME_SKIP_REASON,
}, () => {
  let demoPort = 0;
  const { openPage, closePage } = installBrowserSuite((port) => {
    demoPort = port;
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
      const { cdp, targetId } = await openPage("about:blank");
      try {
        await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
          source: `(() => {
            const mo = new MutationObserver(() => {
              if (document.querySelectorAll(".join-buttons button").length === 2) {
                window.__readyWhenShown = ${ready};
                mo.disconnect();
              }
            });
            mo.observe(document, { childList: true, subtree: true });
          })();`,
        });
        await cdp.send("Page.navigate", { url });
        await cdp.waitFor('document.querySelectorAll(".join-buttons button").length === 2');
        assert.equal(await cdp.eval("window.__readyWhenShown"), false, "not in the first second");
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
});
