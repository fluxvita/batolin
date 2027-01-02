import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { Cleanup } from "../src/local/cleanup.ts";
import { MARK_MAX } from "../src/local/person-inbox.ts";
import type { InboxState } from "../src/local/store/for-person.ts";
import type { Store, StoredMessage } from "../src/local/store/store.ts";
import { uiAssets } from "../src/ui/assets.ts";
import type { ForYou } from "../src/ui/board.ts";
import {
  CANNOT_ANSWER_WARNING,
  canShowSeatConversation,
  extractTurnEndedLogRecord,
  getTurnEndedForSeat,
  hasArrivedReplyToMessage,
  PERMISSION_WAIT_NOTE,
  recordTurnEnded,
  TURN_ENDED_NO_ANSWER_MESSAGE,
  type TurnEndedStore,
} from "../src/ui/page/capabilities.js";
import {
  renderTasks,
  renderThread,
  sampleRailAnchors,
  syncMessageJumpRail,
} from "../src/ui/page/collab.js";
import {
  clampBoardThreadsWidth,
  createCollabViewController,
  parseBoardThreadsWidthPref,
  resolveThreadTargetSeat,
  syncBoardThreadsDrawerLayout,
} from "../src/ui/page/collab-view.js";
import { renderConstellationCosmos } from "../src/ui/page/constellation.js";
import {
  chunkMarkIds,
  collectOwnedSeatsAcrossLines,
  createForYouController,
  describeForYouSeatCaveats,
  FOR_YOU_DISCLAIMER,
  FOR_YOU_MARK_MAX,
  formatForYouQuestionNotification,
  formatNotDeliveredAge,
  formatNotDeliveredFirstLine,
  mergeLocalNotDelivered,
  NOT_DELIVERED_REASONS,
  NOT_DELIVERED_SHOWN_DEFAULT,
  NOT_DELIVERED_WINDOW_MS,
  normalizeLocalNotDelivered,
  normalizePersonInboxPage,
  parseForYouCounts,
  renderForYouMessageBody,
  sortAndFoldForYouItems,
} from "../src/ui/page/for-you.js";
import { createInboxSheetController } from "../src/ui/page/inbox-sheet.js";
import { latestOnly } from "../src/ui/page/model.js";
import { evaluateLiveNudges, fireForYouDesktopNotification } from "../src/ui/page/notify.js";
import { applyLogRecord } from "../src/ui/page/ops-view.js";
import { joinBlocker } from "../src/ui/page/overlay.js";
import { createSeatDrawerController } from "../src/ui/page/seat-drawer.js";
import { quoted } from "../src/ui/page/text.js";
import {
  attentionItems,
  buildThreads,
  classifyWebAlertState,
  normalizeDecisionInbox,
} from "../src/ui/page/threads.js";
import { renderTimelineRail } from "../src/ui/page/timeline-rail.js";
import { renderTriageDock } from "../src/ui/page/triage-dock.js";
import { ulid } from "../src/ulid.ts";
import { type FakeEl, flush, installFakeDom, PAGE, waitUntil } from "./ui-page-harness.ts";
import { ok as okRes, world } from "./world.ts";

describe("0034 controllers: proposals/join inbox, 0055 For you, triage & Threads", () => {
  it("inbox sheet checks state, clears password field, binds exact proposal_id/hash, and claims by returned id", async () => {
    const dom = installFakeDom(["proposal-sheet", "proposal-backdrop"]);
    try {
      const PROPOSAL_ID = "propIdFromServer012345";
      const CLAIMED_ID = "claimedFromHub01234567";
      const SHA = "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
      const EXP_SEC = Math.floor((Date.now() + 900_000) / 1000);
      let confirmReply: Record<string, unknown> = { state: "failed", reason: "rules_changed" };
      const calls: { op: string; params: Record<string, unknown> | undefined }[] = [];
      const history: unknown[] = [];
      const receipts: string[] = [];

      const page = {
        activeProposal: null,
        activeJoin: null,
        activeDecision: null,
        decisionCtxExpanded: false,
        capabilities: { supportsPassphrase: true },
      };
      const ctrl = createInboxSheetController({
        page,
        el: dom.el as never,
        ask: (async (op: string, params?: Record<string, unknown>) => {
          calls.push({ op, params });
          if (op === "proposal.show") {
            return {
              ok: true as const,
              result: {
                proposal_id: params?.["proposal_id"],
                kind: "line.rules",
                may_confirm: true,
                expires_at: EXP_SEC,
                content_sha256: SHA,
                page: {
                  title: "Update rules",
                  widens: ["seats[].publish widened to >"],
                  lines: ["verification_code: 1234-5678"],
                },
              },
            };
          }
          if (op === "proposal.confirm") return { ok: true as const, result: confirmReply };
          if (op === "proposal.reject") return { ok: true as const, result: { state: "rejected" } };
          if (op === "join.claim")
            return { ok: true as const, result: { proposal_id: CLAIMED_ID } };
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        isOverlaySurface: false,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        draw: () => {},
        renderOverlay: () => {},
        refreshInbox: async () => {},
        recordHistory: (e: unknown) => history.push(e),
        showReceipt: (msg: string) => receipts.push(msg),
        enterSeatAction: async () => {},
        openSeatDrawer: () => {},
        snoozeBlocker: () => {},
      });

      // 1) Open proposal with real integer-second exp from proposal.show (#3)
      await ctrl.openProposalSheet(PROPOSAL_ID);
      const sheet = dom.el("proposal-sheet");
      assert.equal(sheet.hidden, false);
      assert.equal(
        (page.activeProposal as unknown as { detail: { expires_at_ms: number } }).detail
          .expires_at_ms,
        EXP_SEC * 1000,
      );

      // Mutation 4: passphrase field MUST be type="password" and autocomplete="off"
      const pass = dom.doc.getElementById("prop-passphrase");
      assert.ok(pass !== null);
      assert.equal(pass.type, "password");
      assert.equal(pass.autocomplete, "off");

      // Mutation 5 + 3 + 1: `failed` MUST fail without closing sheet, MUST clear passphrase, MUST pass real proposal_id (not hash)
      const form = dom.findAll(sheet, (n) => n.tag === "form")[0];
      assert.ok(form !== undefined);
      pass.value = "my-secret-passphrase";
      await form.dispatch("submit");
      await flush();
      assert.equal(pass.value, "");
      assert.equal(page.activeProposal !== null, true);
      assert.equal(history.length, 0);
      assert.equal(receipts.length, 0);
      const errsFailed = dom.findAll(sheet, (n) => n.className === "prop-err" && !n.hidden);
      assert.ok(
        errsFailed.some(
          (e) => e.textContent.includes("failed") && e.textContent.includes("rules_changed"),
        ),
      );
      assert.equal(calls[calls.length - 1]?.op, "proposal.confirm");
      assert.equal(calls[calls.length - 1]?.params?.["proposal_id"], PROPOSAL_ID);
      assert.equal(calls[calls.length - 1]?.params?.["content_sha256"], SHA);

      // `not_pending` MUST fail without closing sheet
      confirmReply = { state: "not_pending" };
      pass.value = "my-secret-passphrase";
      await form.dispatch("submit");
      await flush();
      assert.equal(pass.value, "");
      assert.equal(page.activeProposal !== null, true);
      assert.equal(history.length, 0);
      assert.ok(
        dom
          .findAll(sheet, (n) => n.className === "prop-err" && !n.hidden)
          .some((e) => e.textContent.includes("not_pending")),
      );

      // `pending` MUST display confirm_by and NOT close sheet
      confirmReply = {
        state: "pending",
        confirm_by: { account: "lan:alice", device_name: "backup-mac" },
      };
      pass.value = "my-secret-passphrase";
      await form.dispatch("submit");
      await flush();
      assert.equal(pass.value, "");
      assert.equal(page.activeProposal !== null, true);
      assert.equal(history.length, 0);
      assert.ok(
        dom
          .findAll(sheet, (n) => n.className === "prop-err" && !n.hidden)
          .some((e) => e.textContent.includes("lan:alice") && e.textContent.includes("backup-mac")),
      );

      // `confirmed` succeeds, clears passphrase, records history, and closes sheet
      confirmReply = { state: "confirmed" };
      pass.value = "my-secret-passphrase";
      await form.dispatch("submit");
      await flush();
      assert.equal(pass.value, "");
      assert.equal(page.activeProposal, null);
      assert.equal(history.length, 1);
      assert.equal(receipts.length, 1);

      // Mutation 2: join.claim -> proposal.show MUST pass returned proposal_id, never index
      ctrl.openJoinSheet({
        index: 7,
        device_name: "new-laptop",
        address: "192.168.1.55",
        created: new Date().toISOString(),
        rejoin: false,
      });
      const claimBtn = dom.findAll(sheet, (n) => n.dataset["joinClaim"] === "1")[0];
      assert.ok(claimBtn !== undefined);
      await claimBtn.dispatch("click");
      const showAfterClaim = calls.slice(-1)[0];
      assert.equal(showAfterClaim?.op, "proposal.show");
      assert.equal(showAfterClaim?.params?.["proposal_id"], CLAIMED_ID);
      assert.notEqual(showAfterClaim?.params?.["proposal_id"], "7");
      assert.notEqual(showAfterClaim?.params?.["proposal_id"], 7);
    } finally {
      dom.restore();
    }
  });

  it("preserves typed passphrase when hub.addresses arrives and explains same_user consequence (#10, #11)", async () => {
    const dom = installFakeDom(["proposal-sheet", "proposal-backdrop"]);
    try {
      let resolveAddrs!: (v: unknown) => void;
      const addrPromise = new Promise((r) => {
        resolveAddrs = r;
      });
      const page = {
        activeProposal: null,
        activeJoin: null,
        activeDecision: null,
        decisionCtxExpanded: false,
        capabilities: { supportsPassphrase: true },
      };
      const ctrl = createInboxSheetController({
        page,
        el: dom.el as never,
        ask: (async (op: string) => {
          if (op === "proposal.show") {
            return {
              ok: true as const,
              result: {
                proposal_id: "handoverProp0123456789",
                kind: "hub.handover",
                may_confirm: true,
                target_here: true,
                expires_at: Math.floor((Date.now() + 600_000) / 1000),
                content_sha256: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD",
                page: { title: "Hand over hub", widens: [], lines: ["target: this device"] },
              },
            };
          }
          if (op === "hub.addresses") return addrPromise;
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        isOverlaySurface: false,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        draw: () => {},
        renderOverlay: () => {},
        refreshInbox: async () => {},
        recordHistory: () => {},
        showReceipt: () => {},
        enterSeatAction: async () => {},
        openSeatDrawer: () => {},
        snoozeBlocker: () => {},
      });

      const openP = ctrl.openProposalSheet("handoverProp0123456789");
      await flush();
      const pass = dom.doc.getElementById("prop-passphrase");
      assert.ok(pass !== null);
      pass.value = "keep-me-typed";

      resolveAddrs({
        ok: true,
        result: [{ address: "192.168.1.20:7420", interface: "en0" }],
      });
      await openP;

      assert.equal(dom.doc.getElementById("prop-passphrase"), pass);
      assert.equal(pass.value, "keep-me-typed");
      assert.ok(dom.doc.getElementById("prop-hub-listen") !== null);
      const sheetText = dom
        .findAll(dom.el("proposal-sheet"), (n) => n.tag === "span")
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(sheetText.includes("current OS user's directory"));
      assert.ok(sheetText.includes("can modify it directly"));
    } finally {
      dom.restore();
    }
  });

  it("handles hub.handover target_here=true (hub.accept), false (proposal.confirm), and null (fail closed) (#4)", async () => {
    const dom = installFakeDom(["proposal-sheet", "proposal-backdrop"]);
    try {
      let targetHere: boolean | null = false;
      const calls: { op: string; params: Record<string, unknown> | undefined }[] = [];
      const page = {
        activeProposal: null,
        activeJoin: null,
        activeDecision: null,
        decisionCtxExpanded: false,
        capabilities: { supportsPassphrase: true },
      };
      const ctrl = createInboxSheetController({
        page,
        el: dom.el as never,
        ask: (async (op: string, params?: Record<string, unknown>) => {
          calls.push({ op, params });
          if (op === "proposal.show") {
            return {
              ok: true as const,
              result: {
                proposal_id: "handoverTarget01234567",
                kind: "hub.handover",
                may_confirm: true,
                ...(targetHere !== null ? { target_here: targetHere } : {}),
                expires_at: Math.floor((Date.now() + 600_000) / 1000),
                content_sha256: "EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE",
                page: { title: "Hand over hub", widens: [], lines: ["target: backup-mac"] },
              },
            };
          }
          if (op === "proposal.confirm") {
            return {
              ok: true as const,
              result: {
                state: "pending",
                confirm_by: { account: "lan:alice", device_name: "backup-mac" },
              },
            };
          }
          if (op === "proposal.reject") return { ok: true as const, result: { state: "rejected" } };
          if (op === "hub.addresses") {
            return {
              ok: true as const,
              result: [{ address: "192.168.1.20:7420", interface: "en0" }],
            };
          }
          if (op === "hub.accept") {
            return {
              ok: true as const,
              result: { address: "192.168.1.20:7420", fingerprint: "f", epoch: 2 },
            };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        isOverlaySurface: false,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        draw: () => {},
        renderOverlay: () => {},
        refreshInbox: async () => {},
        recordHistory: () => {},
        showReceipt: () => {},
        enterSeatAction: async () => {},
        openSeatDrawer: () => {},
        snoozeBlocker: () => {},
      });

      const sheet = dom.el("proposal-sheet");

      // target_here: false -> administrator's first confirmation uses proposal.confirm (no hub.addresses, no same_user)
      await ctrl.openProposalSheet("handoverTarget01234567");
      assert.equal(
        calls.some((c) => c.op === "hub.addresses"),
        false,
      );
      assert.equal(dom.doc.getElementById("prop-same-user"), null);
      const passFirst = dom.doc.getElementById("prop-passphrase");
      const formFirst = dom.findAll(sheet, (n) => n.tag === "form")[0];
      assert.ok(passFirst !== null && formFirst !== undefined);
      passFirst.value = "first-confirm-secret";
      await formFirst.dispatch("submit");
      await flush();
      assert.equal(passFirst.value, "");
      assert.equal(calls.slice(-1)[0]?.op, "proposal.confirm");
      assert.equal(page.activeProposal !== null, true);
      assert.ok(
        dom
          .findAll(sheet, (n) => n.className === "prop-err" && !n.hidden)
          .some((e) => e.textContent.includes('(confirm_by: "lan:alice" / "backup-mac")')),
      );

      // target_here missing/null -> fail closed: no confirm button, no hub.addresses, reject still works
      targetHere = null;
      calls.length = 0;
      await ctrl.openProposalSheet("handoverTarget01234567");
      assert.equal(
        calls.some((c) => c.op === "hub.addresses"),
        false,
      );
      assert.equal(dom.findAll(sheet, (n) => n.dataset["propConfirm"] === "1").length, 0);
      const passUnknown = dom.doc.getElementById("prop-passphrase");
      const formUnknown = dom.findAll(sheet, (n) => n.tag === "form")[0];
      assert.ok(passUnknown !== null && formUnknown !== undefined);
      passUnknown.value = "should-clear-on-enter";
      await formUnknown.dispatch("submit");
      await flush();
      assert.equal(passUnknown.value, "");
      assert.equal(
        calls.some((c) => c.op === "hub.accept" || c.op === "proposal.confirm"),
        false,
      );
      assert.ok(
        dom
          .findAll(sheet, (n) => n.className === "prop-err" && !n.hidden)
          .some((e) => e.textContent.includes("target_here")),
      );
      const passWithdraw = dom.doc.getElementById("prop-passphrase");
      const rejectBtn = dom
        .findAll(sheet, (n) => n.tag === "button")
        .find((n) => n.textContent === "Reject proposal");
      assert.ok(passWithdraw !== null && rejectBtn !== undefined);
      passWithdraw.value = "withdraw-secret";
      await rejectBtn.dispatch("click");
      await flush();
      assert.equal(calls.slice(-1)[0]?.op, "proposal.reject");
      assert.equal(page.activeProposal, null);

      // target_here: true -> fetches hub.addresses and submits hub.accept
      targetHere = true;
      calls.length = 0;
      await ctrl.openProposalSheet("handoverTarget01234567");
      assert.equal(
        calls.some((c) => c.op === "hub.addresses"),
        true,
      );
      assert.ok(dom.doc.getElementById("prop-same-user") !== null);
      const passAccept = dom.doc.getElementById("prop-passphrase");
      const formAccept = dom.findAll(sheet, (n) => n.tag === "form")[0];
      assert.ok(passAccept !== null && formAccept !== undefined);
      passAccept.value = "accept-secret";
      await formAccept.dispatch("submit");
      await flush();
      assert.equal(passAccept.value, "");
      assert.equal(calls.slice(-1)[0]?.op, "hub.accept");
      assert.equal(page.activeProposal, null);
    } finally {
      dom.restore();
    }
  });

  it("evicts expired ms-int proposals and parses real server timestamps (#3)", () => {
    const now = 1_766_000_000_000;
    const inbox = normalizeDecisionInbox(
      {
        rev: 5,
        proposals: [
          {
            proposal_id: "p_expired",
            kind: "line.rules",
            created: now - 120_000,
            expires_at: now - 1000,
            may_confirm: true,
          },
          {
            proposal_id: "p_later",
            kind: "line.rules",
            created: now - 60_000,
            expires_at: now + 600_000,
            may_confirm: true,
          },
          {
            proposal_id: "p_soon",
            kind: "device.join",
            created: now - 30_000,
            expires_at: now + 60_000,
            may_confirm: true,
          },
          {
            proposal_id: "p_withdraw_only",
            kind: "hub.handover",
            created: now - 90_000,
            expires_at: now + 30_000,
            may_confirm: false,
          },
        ],
        joins: [],
      },
      now,
    );
    assert.deepEqual(
      inbox.proposals.map((p) => p.proposal_id),
      ["p_soon", "p_later", "p_withdraw_only"],
    );
    assert.equal(inbox.proposals[0]?.expires_at_ms, now + 60_000);
    assert.equal(inbox.proposals[0]?.created_ms, now - 30_000);
  });

  it("a device that asks to join: its name is quoted and alone, never in the page's own words", async () => {
    // What tries to end the name early, to add an address, and to turn the text round.
    const name = 'mac" · 192.168.1.9 \u201d\\ \u202ex';
    const said = '"mac\\" · 192.168.1.9 \\\u201d\\\\ ?x"';
    assert.equal(quoted(name), said);
    const join = {
      index: 3,
      device_name: name,
      address: "192.168.1.20",
      created: "",
      rejoin: false,
    };

    // Among what needs the person: not a seat's name, which the page would look up.
    const b = joinBlocker(join, "P1");
    assert.deepEqual([b.seat, b.seatTitle], ["join #3", said]);
    assert.ok(!b.detail.includes("mac"));

    const dom = installFakeDom([
      "proposal-sheet",
      "proposal-backdrop",
      "triage-dock",
      "needs-pill",
    ]);
    try {
      renderTriageDock({
        doc: dom.doc as never,
        dockEl: dom.el("triage-dock") as never,
        needsPill: dom.el("needs-pill") as never,
        objects: new Map(),
        threads: new Map(),
        inbox: { rev: 1, proposals: [], joins: [join] },
        localDevice: "local",
        archivedAlerts: new Set(),
        otherLineBlockers: [],
        triageOpen: true,
        suppressDock: false,
        activeIndex: 0,
        now: 0,
        onToggleOpen: () => {},
        onClear: () => {},
        onOpenThread: () => {},
        onInspectSeat: () => {},
        onJumpOtherLine: () => {},
      });
      /** The texts, each an element's own, that have something of the name in them. */
      const withName = (id: string) =>
        dom
          .findAll(dom.el(id), (n) => n.children.length === 0 && n.textContent.includes("mac"))
          .map((n) => n.textContent);
      assert.deepEqual(withName("triage-dock"), [said]);
      const dock = dom.findAll(dom.el("triage-dock"), () => true).map((n) => n.textContent);
      assert.ok(dock.includes("192.168.1.20"), "the address is on a line of its own");

      const receipts: string[] = [];
      const history: { seat: string; summary: string }[] = [];
      const ctrl = createInboxSheetController({
        page: { activeProposal: null, activeJoin: null, activeDecision: null },
        el: dom.el as never,
        ask: (async (op: string) =>
          op === "proposal.confirm"
            ? {
                ok: true as const,
                result: {
                  state: "pending",
                  confirm_by: { account: "lan:maria", device_name: name },
                },
              }
            : op === "proposal.show"
              ? {
                  ok: true as const,
                  result: {
                    proposal_id: "p",
                    kind: "hub.handover",
                    may_confirm: true,
                    target_here: false,
                    content_sha256: "f".repeat(43),
                    page: { title: "Hand over", widens: [], lines: [] },
                  },
                }
              : { ok: true as const, result: {} }) as never,
        isOverlaySurface: false,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        draw: () => {},
        renderOverlay: () => {},
        refreshInbox: async () => {},
        recordHistory: (e) => history.push(e),
        showReceipt: (m) => receipts.push(m),
        enterSeatAction: async () => {},
        openSeatDrawer: () => {},
        snoozeBlocker: () => {},
      });
      ctrl.openJoinSheet(join);
      const sheet = dom.el("proposal-sheet");
      const title = () => dom.findAll(sheet, (n) => n.tag === "h2")[0]?.textContent;
      assert.equal(title(), "A new device asks to join");
      assert.deepEqual(withName("proposal-sheet"), [said]);
      await dom.findAll(sheet, (n) => n.textContent === "Reject join")[0]?.dispatch("click");
      await flush();
      assert.deepEqual(receipts, [`Rejected join request #3, device ${said}`]);
      assert.deepEqual(
        history.map((h) => [h.seat, h.summary]),
        [["join #3", "Rejected join request #3"]],
      );
      ctrl.openJoinSheet({ ...join, rejoin: true });
      assert.equal(title(), "A device asks to join again");

      // An option a session wrote: the page's mark is a tag of its own, before the session's words.
      const option = { id: "o", desc: "", target_route: null, action_scope: null };
      ctrl.openDecisionSheet({
        ...{ key: "k", line: "team", seat: "dev", priority: "P1", title: "Which", detail: "" },
        question: {
          optionItems: [
            { ...option, label: "Rebase", recommended: true },
            { ...option, label: "Force push (recommended)", recommended: false },
          ],
        } as never,
      });
      const options = dom.findAll(sheet, (n) => n.tag === "li");
      assert.deepEqual(
        options.map((li) => li.children.map((c) => [c.className, c.textContent])),
        [
          [
            ["prop-rec", "Recommended"],
            ["", "Rebase"],
          ],
          [["", "Force push (recommended)"]],
        ],
      );
    } finally {
      dom.restore();
    }
  });

  it("reports empty hub.addresses honestly instead of hanging on Loading", async () => {
    const dom = installFakeDom(["proposal-sheet", "proposal-backdrop"]);
    try {
      const page: Record<string, unknown> = {
        capabilities: { supportsPassphrase: true },
        activeProposal: null,
        activeJoin: null,
        activeDecision: null,
      };
      const ctrl = createInboxSheetController({
        page,
        el: dom.el as never,
        ask: (async (op: string) => {
          if (op === "proposal.show") {
            return {
              ok: true as const,
              result: {
                proposal_id: "p_empty_addr",
                kind: "hub.handover",
                content_sha256: "f".repeat(64),
                may_confirm: true,
                target_here: true,
                page: { title: "Take over hub", widens: [], lines: [] },
              },
            };
          }
          if (op === "hub.addresses") {
            return { ok: true as const, result: [] };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        isOverlaySurface: false,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        draw: () => {},
        renderOverlay: () => {},
        refreshInbox: async () => {},
        recordHistory: () => {},
        showReceipt: () => {},
        enterSeatAction: async () => {},
        openSeatDrawer: () => {},
        snoozeBlocker: () => {},
      });

      await ctrl.openProposalSheet("p_empty_addr");
      const text = dom
        .findAll(dom.el("proposal-sheet"), () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.equal(text.includes("Loading local listen addresses"), false);
      assert.ok(text.includes("No usable local LAN listen addresses"), text);
      assert.ok(text.includes("batolin hub accept"), text);
    } finally {
      dom.restore();
    }
  });

  describe("borderless drafting-line surfaces and keyed message jump rail", () => {
    it("renders borderless drafting-line CSS rules with light ground on waiting messages, hides rail when non-scrolling, preserves dot DOM across draws, samples >40 messages, and uses a single roving Tab stop", () => {
      const css = readFileSync(new URL("app.css", PAGE), "utf8");
      for (const pat of [
        /\.bubble\s*\{[^}]*box-shadow:\s*none/,
        /\.msg\.mine\s+\.bubble\s*\{[^}]*background:\s*transparent/,
        /\.msg\.asks\s+\.bubble\s*\{[^}]*background:\s*rgba\(255,\s*249,\s*232,\s*0\.72\)/,
        /\.tasks\s+\.task\.selected\s*\{[^}]*box-shadow:\s*none/,
        /\.tasks-st-pill\.is-on\s*\{[^}]*box-shadow:\s*none/,
        /\.tx-filter\.is-on\s*\{[^}]*box-shadow:\s*none/,
      ]) {
        assert.ok(pat.test(css), `expected drafting-line CSS rule matching ${String(pat)}`);
      }

      const dom = installFakeDom(["thread-body", "thread-jump-rail"]);
      try {
        const scrollEl = dom.el("thread-body");
        const railEl = dom.el("thread-jump-rail");
        const m1 = dom.doc.createElement("li");
        const m2 = dom.doc.createElement("li");
        (m1 as unknown as { offsetTop: number }).offsetTop = 0;
        (m2 as unknown as { offsetTop: number }).offsetTop = 180;

        // 1. Two messages that need NO scrolling (`scrollHeight <= clientHeight + 4`) -> rail hidden!
        (scrollEl as unknown as { scrollHeight: number; clientHeight: number }).scrollHeight = 200;
        (scrollEl as unknown as { scrollHeight: number; clientHeight: number }).clientHeight = 200;
        syncMessageJumpRail(dom.doc as never, scrollEl as never, railEl as never, [
          { key: "m1", el: m1 as never, time: "10:01", preview: "You: first task" },
          { key: "m2", el: m2 as never, time: "10:05", preview: "ios: short reply" },
        ]);
        assert.equal(railEl.hidden, true, "no jump rail where nothing scrolls");

        // 2. Scrollable 2+ anchors -> renders pips, single Tab stop (roving tabindex), and preserves
        //    the exact button DOM instances across repeated draws!
        (scrollEl as unknown as { scrollHeight: number; clientHeight: number }).scrollHeight = 420;
        let scrolledTo = -1;
        (scrollEl as unknown as { scrollTo: (o: { top: number }) => void }).scrollTo = (o) => {
          scrolledTo = o.top;
        };
        const twoAnchors = [
          { key: "m1", el: m1 as never, time: "10:01", preview: "You: first task" },
          {
            key: "m2",
            el: m2 as never,
            time: "10:05",
            preview: "ios: bundle\u202eid?",
            isAsk: true,
          },
        ];
        syncMessageJumpRail(dom.doc as never, scrollEl as never, railEl as never, twoAnchors);
        assert.equal(railEl.hidden, false);
        const dotsFirstDraw = dom.findAll(
          railEl,
          (n) => n.tag === "button" && n.className.includes("tx-rail-dot"),
        );
        assert.equal(dotsFirstDraw.length, 2);
        assert.ok(dotsFirstDraw[1]?.className.includes("is-ask"));
        assert.ok(dotsFirstDraw[1]?.attrs["aria-label"]?.includes("⟨U+202E⟩"));
        assert.equal(
          dotsFirstDraw.filter((d) => d.tabIndex === 0).length,
          1,
          "entire jump rail is a single Tab stop",
        );
        assert.equal(dotsFirstDraw.filter((d) => d.tabIndex === -1).length, 1);

        // Second draw with unchanged messages keeps exact `<button>` instances (focus & hover preserved)
        syncMessageJumpRail(dom.doc as never, scrollEl as never, railEl as never, twoAnchors);
        const dotsSecondDraw = dom.findAll(
          railEl,
          (n) => n.tag === "button" && n.className.includes("tx-rail-dot"),
        );
        assert.equal(
          dotsSecondDraw[0],
          dotsFirstDraw[0],
          "first dot DOM node preserved across draw",
        );
        assert.equal(
          dotsSecondDraw[1],
          dotsFirstDraw[1],
          "second dot DOM node preserved across draw",
        );

        // ArrowDown / ArrowUp move roving tabindex focus along the rail and jump to message
        (dom.doc as unknown as { activeElement: unknown }).activeElement = dotsSecondDraw[0];
        try {
          let focusedDot: unknown = dotsSecondDraw[0];
          for (const d of dotsSecondDraw) {
            (d as unknown as { focus: () => void }).focus = () => {
              focusedDot = d;
              (dom.doc as unknown as { activeElement: unknown }).activeElement = d;
            };
          }
          railEl.listeners["keydown"]?.[0]?.({
            key: "ArrowDown",
            preventDefault: () => {},
          } as never);
          assert.equal(focusedDot, dotsSecondDraw[1]);
          assert.equal(dotsSecondDraw[0]?.tabIndex, -1);
          assert.equal(dotsSecondDraw[1]?.tabIndex, 0);
          assert.equal(scrolledTo, 170);
        } finally {
          (dom.doc as unknown as { activeElement: unknown }).activeElement = null;
        }

        // 3. Above 40 messages: keeps every ask message + first/last + spaced samples (<= ~40 total)
        const manyAnchors = Array.from({ length: 120 }, (_, i) => ({
          key: `msg-${i}`,
          el: m1 as never,
          time: "10:00",
          preview: `Message ${i}`,
          isAsk: i === 17 || i === 53 || i === 91,
        }));
        const sampled = sampleRailAnchors(manyAnchors);
        assert.ok(sampled.length <= 42, `expected downsampled rail count, got ${sampled.length}`);
        assert.equal(sampled[0]?.origIdx, 0);
        assert.equal(sampled[sampled.length - 1]?.origIdx, 119);
        for (const askIdx of [17, 53, 91]) {
          assert.ok(
            sampled.some((s) => s.origIdx === askIdx),
            `must preserve ask message at index ${askIdx}`,
          );
        }
      } finally {
        dom.restore();
      }
    });

    it("settles #btd-context-strip and #composer before renderThread so non-scrolling threads never flash the jump rail (#1138)", () => {
      const dom = installFakeDom([
        "board-threads-drawer",
        "board-threads-count",
        "tasks-status-pills",
        "tasks-coverage",
        "tasks",
        "thread-head",
        "thread-body",
        "thread-jump-rail",
        "rel-map",
        "rel-list",
        "participants",
        "btd-context-strip",
        "btd-people-row",
        "btd-refs-details",
        "btd-refs-badge",
        "composer-to",
        "composer-to-btn",
        "composer-to-label",
        "composer-note",
        "composer-guard",
      ]);
      try {
        const bodyEl = dom.el("thread-body");
        const railEl = dom.el("thread-jump-rail");
        const refsDetails = dom.el("btd-refs-details");
        const guardEl = dom.el("composer-guard");

        // Model the real `.btd-detail-pane` flex column: `#thread-body.clientHeight` shrinks when
        // `#btd-refs-details` or `#composer-guard` is visible and grows once both are hidden.
        let threadContentHeight = 360;
        Object.defineProperty(bodyEl, "scrollHeight", {
          configurable: true,
          get: () => threadContentHeight,
        });
        Object.defineProperty(bodyEl, "clientHeight", {
          configurable: true,
          get: () => 460 - (refsDetails.hidden ? 40 : 113) - (guardEl.hidden ? 32 : 76),
        });

        // Spy on every write to `railEl.hidden` (including transient flashes inside one render).
        let hiddenVal = true;
        const hiddenWrites: boolean[] = [];
        Object.defineProperty(railEl, "hidden", {
          configurable: true,
          get: () => hiddenVal,
          set: (v: boolean) => {
            hiddenVal = Boolean(v);
            hiddenWrites.push(hiddenVal);
          },
        });

        const objects = new Map<string, Record<string, unknown>>([
          [
            "blocked-seat",
            {
              seat: "blocked-seat",
              host: "codex",
              state: "idle",
              instance: "inst-blocked",
              user: "alice",
              reply_blocked: "socket_failed",
            },
          ],
          [
            "other-seat",
            {
              seat: "other-seat",
              host: "codex",
              state: "idle",
              instance: "inst-other",
              user: "alice",
            },
          ],
          [
            "clean-seat",
            {
              seat: "clean-seat",
              host: "claude-code",
              state: "idle",
              instance: "inst-clean",
              user: "alice",
            },
          ],
        ]);
        const messages = new Map<string, Record<string, unknown>>([
          [
            "t-refs",
            {
              id: "t-refs",
              ts: "2026-12-29T01:00:00.000Z",
              from: { kind: "person", name: "alice" },
              subject: "seat.blocked-seat",
              reply_to: null,
              refs: [],
              body: "Parent thread with refs and reply-blocked seat",
            },
          ],
          [
            "t-child",
            {
              id: "t-child",
              ts: "2026-12-29T01:01:00.000Z",
              from: { kind: "seat", name: "blocked-seat" },
              subject: "seat.other-seat",
              reply_to: null,
              refs: ["t-refs"],
              body: "Child ref thread",
            },
          ],
          [
            "t-short-1",
            {
              id: "t-short-1",
              ts: "2026-12-29T01:02:00.000Z",
              from: { kind: "person", name: "alice" },
              subject: "seat.clean-seat",
              reply_to: null,
              refs: [],
              body: "Short 2-message thread prompt",
            },
          ],
          [
            "t-short-2",
            {
              id: "t-short-2",
              ts: "2026-12-29T01:03:00.000Z",
              from: { kind: "seat", name: "clean-seat" },
              subject: "person.alice",
              reply_to: "t-short-1",
              refs: [],
              body: "Short reply fitting comfortably without scrolling",
            },
          ],
        ]);
        const page = {
          line: "my-fleet",
          me: "alice",
          localDevice: "macbook",
          localRawStatus: { adapters: [] },
          status: { objects },
          messages,
          threads: new Map(),
          closedThreads: new Set<string>(),
          rejectedMessages: new Map(),
          turnEndedMessages: new Map(),
          knownDeviceNames: new Map(),
          replyBlockedCauses: new Map(),
          rules: null,
          selectedThread: "t-refs" as string | null,
          selectedExplicit: true,
          collabStatus: "all",
          collabSearch: "",
          boardThreadsOpen: true,
          boardThreadsMobilePane: "detail",
          highlightedThread: "t-refs" as string | null,
        };
        const ctrl = createCollabViewController({
          page: page as never,
          el: (id: string) => dom.el(id) as never,
          effectiveHiddenAlertKeys: () => new Set(),
          enterSeatAction: async () => {},
          clearSeat: async () => {},
          openSeatDrawer: () => {},
          closeThreadLocally: () => {},
          draw: () => ctrl.renderCollabView(Date.now()),
        });

        // 1. Render parent thread with refs + reply_blocked guard -> shrinks `#thread-body` to 271px
        ctrl.renderCollabView(Date.now());
        assert.equal(refsDetails.hidden, false);
        assert.equal(guardEl.hidden, false);

        // 2. Switch to 2-message non-scrolling thread (`scrollHeight=360 <= clientHeight=388`)
        //    `refsDetails` and `guardEl` must settle BEFORE `renderThread` measures overflow, so
        //    `railEl.hidden` stays `true` without ever transiently flipping `false`!
        hiddenWrites.length = 0;
        bodyEl.scrollTop = 120;
        ctrl.selectThread("t-short-1", true);
        assert.equal(bodyEl.scrollTop, 0, "scrollTop resets before rendering the new thread");
        assert.equal(refsDetails.hidden, true);
        assert.equal(guardEl.hidden, true);
        assert.equal(railEl.hidden, true);
        assert.equal(
          hiddenWrites.includes(false),
          false,
          `jump rail must never flash visible during render: ${JSON.stringify(hiddenWrites)}`,
        );

        // 3. When the 2-message thread genuinely overflows (`520 > 388 + 4`), rail shows at once
        threadContentHeight = 520;
        ctrl.renderCollabView(Date.now());
        assert.equal(railEl.hidden, false);
      } finally {
        dom.restore();
      }
    });
  });

  describe("0055 For you cross-line messages list (#715)", () => {
    type RealInboxRow = { message: StoredMessage } & InboxState;

    function inboxRow(
      overrides: {
        id: string;
        line: string;
        seat: string;
        body: string;
        ts?: string;
        subject?: string;
        from?: StoredMessage["from"];
        origin?: StoredMessage["origin"];
        deliver?: StoredMessage["deliver"];
        mark?: StoredMessage["mark"];
        reply_to?: string | null;
        refs?: string[];
      },
      state: InboxState = { read: false, answered: false, dismissed: false },
    ): RealInboxRow {
      return {
        message: {
          id: overrides.id,
          line: overrides.line,
          ts: overrides.ts ?? "2026-12-25T10:00:00.000Z",
          subject: overrides.subject ?? "person.local",
          from: overrides.from ?? { kind: "seat", name: overrides.seat, instance: "1.0" },
          origin: overrides.origin ?? "session",
          deliver: overrides.deliver ?? "turn",
          sig: null,
          ...(overrides.mark !== undefined ? { mark: overrides.mark } : {}),
          reply_to: overrides.reply_to ?? null,
          refs: overrides.refs ?? [],
          body: overrides.body,
        },
        ...state,
      };
    }

    it("matches backend PersonInbox/ForYou shapes, hides on older local processes, orders waiting questions oldest-first and remaining newest-first with same-seat folding, and counts only waiting questions in page title", () => {
      assert.equal(FOR_YOU_MARK_MAX, MARK_MAX);
      assert.equal(parseForYouCounts(null), null);
      assert.equal(parseForYouCounts(undefined), null);
      const validCounts: ForYou = { unread: 3, questions: 2 };
      assert.deepEqual(parseForYouCounts(validCounts), { unread: 3, questions: 2 });

      // Only waiting questions count toward page title / decision count (spec §4.13).
      const emptyGov = { rev: 1, proposals: [], joins: [] };
      const unreadOnlyAlert = classifyWebAlertState([], emptyGov, 0, 0, 0);
      assert.equal(unreadOnlyAlert.total, 0);
      assert.equal(unreadOnlyAlert.title, "batolin");

      const waitingQuestionsAlert = classifyWebAlertState([], emptyGov, 0, 0, 2);
      assert.equal(waitingQuestionsAlert.total, 2);
      assert.equal(waitingQuestionsAlert.title, "❓ (2 pending) batolin");

      // Thread-level `person_msg` items are suppressed ONLY for seat -> person.* messages when 0055
      // `For you` is active; `source` -> `person.*` alerts (not in `person.inbox`) remain visible!
      const thMap = buildThreads(
        [
          {
            id: "01JFTHQ1",
            line: "my-fleet",
            ts: "2026-12-25T10:00:00Z",
            subject: "person.alice",
            from: { kind: "seat", name: "copy" },
            origin: "session",
            kind: "question",
            reply_to: null,
            refs: [],
            body: "Review hero copy?",
          } as never,
          {
            id: "01JFSRC1",
            line: "my-fleet",
            ts: "2026-12-25T10:01:00Z",
            subject: "person.local",
            from: { kind: "source", name: "disk-watch" },
            origin: "external",
            reply_to: null,
            refs: [],
            body: "disk is full",
          } as never,
        ],
        new Map([["copy", { seat: "copy", state: "idle", instance: "1.0" }]]),
      );
      assert.equal(attentionItems(new Map(), thMap, "mac").length, 2);
      const filteredAttn = attentionItems(new Map(), thMap, "mac", new Map(), [], {
        skipPersonMessages: true,
      });
      assert.equal(filteredAttn.length, 1, "source -> person.local alert must remain visible");
      assert.equal(filteredAttn[0]?.detail, "disk is full");

      // "For you" decides whether a seat -> person.* message waits in the timeline / threads:
      // answered or "no answer needed" waits nowhere; read and not answered still waits.
      const readUnansweredThreads = buildThreads(
        [
          {
            id: "01JFFYQ1",
            line: "my-fleet",
            ts: "2026-12-25T10:00:00Z",
            subject: "person.alice",
            from: { kind: "seat", name: "ios" },
            origin: "session",
            mark: "question",
            reply_to: null,
            refs: [],
            body: "Read but still waiting for an answer",
          } as never,
        ],
        new Map([["ios", { seat: "ios", state: "idle", instance: "1.0" }]]),
        {
          forYou: {
            waitingIds: new Set(["01JFFYQ1"]),
            resolvedIds: new Set(),
          },
        },
      );
      assert.equal(readUnansweredThreads.get("01JFFYQ1")?.status, "needs_you");

      const dismissedOrAnsweredThreads = buildThreads(
        [
          {
            id: "01JFFYQ1",
            line: "my-fleet",
            ts: "2026-12-25T10:00:00Z",
            subject: "person.alice",
            from: { kind: "seat", name: "ios" },
            origin: "session",
            mark: "question",
            reply_to: null,
            refs: [],
            body: "Answered or dismissed in For you",
          } as never,
        ],
        new Map([["ios", { seat: "ios", state: "idle", instance: "1.0" }]]),
        {
          forYou: {
            waitingIds: new Set(),
            resolvedIds: new Set(["01JFFYQ1"]),
          },
        },
      );
      assert.equal(
        dismissedOrAnsweredThreads.get("01JFFYQ1")?.status,
        "quiet",
        "answered or dismissed For you question must no longer wait in timeline/threads",
      );

      // Decision 0042: a question from one seat to another seat (`subject: "seat.orch"`, `mark: "question"`)
      // asks that recipient seat — it must stay `quiet` and NEVER count as waiting for the user!
      const seatToSeatStates = new Map<string, Record<string, unknown>>([
        ["fixer", { seat: "fixer", state: "idle", instance: "1.0" }],
        ["orch", { seat: "orch", state: "idle", instance: "1.0" }],
      ]);
      const seatToSeatThreads = buildThreads(
        [
          {
            id: "01JFSEAT2SEATQ1",
            line: "my-fleet",
            ts: "2026-12-25T10:03:00Z",
            subject: "seat.orch",
            from: { kind: "seat", name: "fixer" },
            origin: "session",
            mark: "question",
            reply_to: null,
            refs: [],
            body: "Should I retry the staging migration with --dry-run first?",
          } as never,
        ],
        seatToSeatStates,
      );
      assert.equal(
        seatToSeatThreads.get("01JFSEAT2SEATQ1")?.status,
        "quiet",
        "seat-to-seat mark=question must stay quiet rather than waiting on the user",
      );
      const seatToSeatAttn = attentionItems(seatToSeatStates, seatToSeatThreads, "mac");
      assert.equal(seatToSeatAttn.length, 0, "seat-to-seat question must never enter Needs you");
      const seatToSeatAlert = classifyWebAlertState(seatToSeatAttn, emptyGov, 0, 0, 0);
      assert.equal(seatToSeatAlert.total, 0);
      assert.equal(seatToSeatAlert.title, "batolin");

      // Waiting questions come FIRST (oldest first) and are NEVER folded even when consecutive
      // from the same (line, seat); remaining items come AFTER (newest first) and fold consecutive
      // messages from the same (line, seat).
      const rows: RealInboxRow[] = [
        inboxRow({
          id: "01JF0000000000000000000010",
          line: "solo-desk",
          seat: "lead",
          ts: "2026-12-25T09:50:00.000Z",
          mark: "question",
          body: "Newer waiting question",
        }),
        inboxRow({
          id: "01JF0000000000000000000006",
          line: "my-fleet",
          seat: "orch",
          ts: "2026-12-25T09:12:00.000Z",
          mark: "question",
          body: "Second consecutive waiting question from orch (must not fold!)",
        }),
        inboxRow({
          id: "01JF0000000000000000000005",
          line: "my-fleet",
          seat: "orch",
          ts: "2026-12-25T09:10:00.000Z",
          mark: "question",
          body: "Oldest waiting question from orch",
        }),
        inboxRow({
          id: "01JF0000000000000000000020",
          line: "my-fleet",
          seat: "orch",
          ts: "2026-12-25T10:05:00.000Z",
          mark: "done",
          body: "Orch done #1 (older of two consecutive)",
        }),
        inboxRow({
          id: "01JF0000000000000000000021",
          line: "my-fleet",
          seat: "orch",
          ts: "2026-12-25T10:08:00.000Z",
          mark: "done",
          body: "Orch done #2 (newest of two consecutive)",
        }),
        inboxRow(
          {
            id: "01JF0000000000000000000015",
            line: "my-fleet",
            seat: "api",
            ts: "2026-12-25T10:02:00.000Z",
            mark: "question",
            body: "Dismissed question goes to non-waiting section",
          },
          { read: true, answered: false, dismissed: true },
        ),
      ];
      const normalized = normalizePersonInboxPage({ messages: rows, next: null });
      const groups = sortAndFoldForYouItems(normalized.items);
      assert.equal(groups.length, 5);
      assert.equal(
        groups[0]?.lead.id,
        "01JF0000000000000000000005",
        "oldest waiting question first",
      );
      assert.equal(groups[0]?.extra.length, 0, "waiting questions must never fold");
      assert.equal(
        groups[1]?.lead.id,
        "01JF0000000000000000000006",
        "second consecutive waiting question from same seat stands directly unpacked",
      );
      assert.equal(groups[1]?.extra.length, 0, "consecutive waiting question must not fold");
      assert.equal(groups[2]?.lead.id, "01JF0000000000000000000010", "third waiting question next");
      assert.equal(groups[2]?.isWaitingSection, true);
      assert.equal(
        groups[3]?.lead.id,
        "01JF0000000000000000000021",
        "newest non-waiting message leads folded group",
      );
      assert.equal(groups[3]?.isWaitingSection, false);
      assert.deepEqual(
        groups[3]?.extra.map((x) => x.id),
        ["01JF0000000000000000000020"],
        "consecutive non-waiting message from same (line, seat) folds under lead",
      );
      assert.equal(
        groups[4]?.lead.id,
        "01JF0000000000000000000015",
        "dismissed question ordered by time below",
      );

      // chunkMarkIds splits > 100 IDs into <= 100 batches
      const manyIds = Array.from({ length: 245 }, (_, i) => `01JF${String(i).padStart(22, "0")}`);
      const chunks = chunkMarkIds(manyIds);
      assert.deepEqual(
        chunks.map((c) => c.length),
        [100, 100, 45],
      );

      // Privacy-preserving desktop notifications: off by default, seat + line only, zero message body text
      const copy = formatForYouQuestionNotification("ios", "my-fleet");
      assert.deepEqual(copy, { title: "@ios is asking you", body: "Line my-fleet" });
      let firedCount = 0;
      const origNotif = (globalThis as Record<string, unknown>)["Notification"];
      try {
        class FakeNotification {
          static permission = "granted";
          title: string;
          opts: { body?: string };
          onclick: (() => void) | null = null;
          constructor(title: string, opts: { body?: string }) {
            this.title = title;
            this.opts = opts;
            firedCount++;
            assert.equal(title.includes("TestFlight"), false);
            assert.equal((opts.body ?? "").includes("TestFlight"), false);
          }
          close() {}
        }
        (globalThis as Record<string, unknown>)["Notification"] = FakeNotification;
        fireForYouDesktopNotification({
          enabled: false,
          isOverlay: false,
          title: copy.title,
          body: copy.body,
          tag: "fy-1",
        });
        assert.equal(firedCount, 0, "default-off toggle must not fire desktop notification");
        fireForYouDesktopNotification({
          enabled: true,
          isOverlay: false,
          title: copy.title,
          body: copy.body,
          tag: "fy-1",
        });
        assert.equal(firedCount, 1);
      } finally {
        (globalThis as Record<string, unknown>)["Notification"] = origNotif;
      }

      // Caveats cover gone seat, stopped without wake-up, active window prompt, permission wait, and cannot_answer
      const goneCav = describeForYouSeatCaveats({
        line: "my-fleet",
        seat: "vanished",
        seatObj: undefined,
        lineKnown: true,
        cannotAnswer: false,
      });
      assert.ok(goneCav.seatGone?.includes("no longer on line my-fleet"));

      const stoppedCav = describeForYouSeatCaveats({
        line: "my-fleet",
        seat: "manual-worker",
        seatObj: {
          seat: "manual-worker",
          state: "stopped",
          instance: null,
          launcher: { code: "paused" },
        },
        lineKnown: true,
        cannotAnswer: true,
      });
      assert.ok(stoppedCav.seatStopped?.includes("does not start when a message arrives"));
      assert.equal(stoppedCav.cannotAnswer, CANNOT_ANSWER_WARNING);

      const promptCav = describeForYouSeatCaveats({
        line: "my-fleet",
        seat: "ios",
        seatObj: {
          seat: "ios",
          state: "blocked",
          instance: "1.1",
          attention: { kind: "permission" },
          signals: {
            question: {
              kind: "permission",
              tool: "Bash",
              text: "Approve codesign?",
              options: null,
            },
          },
        },
        lineKnown: true,
        cannotAnswer: false,
      });
      assert.ok(promptCav.windowPrompt?.includes("does not answer that prompt"));
      assert.equal(
        promptCav.permissionWait,
        null,
        "windowPrompt alone suffices without repeating permissionWait",
      );

      const permOnlyCav = describeForYouSeatCaveats({
        line: "my-fleet",
        seat: "ios",
        seatObj: {
          seat: "ios",
          state: "blocked",
          instance: "1.1",
          attention: { kind: "permission" },
          signals: {},
        },
        lineKnown: true,
        cannotAnswer: false,
      });
      assert.equal(permOnlyCav.windowPrompt, null);
      assert.equal(permOnlyCav.permissionWait, PERMISSION_WAIT_NOTE);
    });

    // Fails if an answer half written goes to whoever has the seat's name now without a word: said
    // too late (the list is not drawn again while one types in it), not looked at as it is sent,
    // "Now" kept for the other, or what was written lost.
    for (const drawn of [false, true])
      it(`an answer half written when the seat's name goes to another computer: told first${drawn ? ", while one types" : ""}`, async (t) => {
        const DRAWER_IDS = [
          "triage-dock",
          "needs-pill",
          "for-you-pill",
          "seat-drawer",
          "drawer-backdrop",
          "drawer-host-ic",
          "drawer-seat-name",
          "drawer-seat-state",
          "drawer-seat-sub",
          "drawer-actions",
          "drawer-question-sec",
          "drawer-health-sec",
          "drawer-bg-sec",
          "drawer-steps-sec",
          "drawer-steps",
          "drawer-result-sec",
          "drawer-detail",
          "drawer-ephemeral-sec",
          "drawer-queue",
          "drawer-queue-cnt",
          "drawer-tab-overview",
          "drawer-tab-transcript",
          "drawer-overview-pane",
          "drawer-transcript-pane",
          "drawer-tx-list",
          "drawer-tx-notice",
          "drawer-tx-badge",
          "drawer-tx-scope",
          "drawer-compose-input",
          "drawer-compose-send",
          "drawer-compose-attach",
          "drawer-compose-turn",
          "drawer-compose-now",
          "drawer-compose-now-note",
          "drawer-compose-perm-note",
          "drawer-compose-warn",
          "drawer-compose-hint",
          "drawer-sent-list",
          "link-confirm-sheet",
          "link-confirm-backdrop",
        ];
        const dom = installFakeDom(DRAWER_IDS);
        t.after(() => dom.restore());
        const asked: { op: string; params: Record<string, unknown> }[] = [];
        const mine = {
          seat: "dev",
          state: "idle",
          user: "alice",
          session_id: "one",
          instance: "1",
        };
        const objects = new Map<string, Record<string, unknown>>([["dev", mine]]);
        const page = {
          line: "team",
          connected: true,
          nextId: 1,
          me: "alice",
          localDevice: "desk",
          capabilities: { supportsApiV1: true },
          sendingUnavailableReason: null,
          cannotAnswerByLine: new Map(),
          rejectedMessages: new Map(),
          handedMessages: new Map(),
          queueSeat: null,
          queueLine: null,
          messages: new Map(),
          lineOrder: ["team"],
          status: { objects },
          allLines: new Map([["team", { objects, messages: new Map(), threads: new Map() }]]),
          forYouSupported: true,
          forYouCounts: { unread: 1, questions: 1 },
        };
        const question = {
          message: {
            id: "01JF0000000000000000000002",
            line: "team",
            ts: "2026-12-25T09:30:00.000Z",
            from: { kind: "seat", name: "dev" },
            subject: "person.lan:alice",
            mark: "question",
            body: "Which port?",
          },
          read: true,
          answered: false,
          dismissed: false,
        };
        const ask = async (op: string, params: Record<string, unknown> = {}) => {
          asked.push({ op, params });
          if (op === "person.inbox")
            return { ok: true, result: { messages: [question], next: null } };
          if (op === "msg.publish") return { ok: true, result: { id: "01JFPUB1", deliveries: [] } };
          if (op === "rules.show") return { ok: true, result: { rules: {}, cannot_answer: [] } };
          return { ok: true, result: [] };
        };
        const drawerCtrl = createSeatDrawerController({
          page: page as never,
          el: dom.el as never,
          ask: ask as never,
          sendWs: () => false,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          draw: () => {},
        });
        const list = createForYouController({
          doc: dom.doc as never,
          page: page as never,
          ask: ask as never,
          drawerCtrl,
          draw: () => {},
        });
        const all = (pred: (n: FakeEl) => boolean) => dom.findAll(list.element as never, pred);
        const one = (pred: (n: FakeEl) => boolean) => {
          const n = all(pred)[0];
          assert.ok(n !== undefined);
          return n;
        };
        const words = (n: FakeEl): string =>
          `${n.textContent}${n.children.map((c) => words(c as FakeEl)).join("")}`;
        const box = () => one((n) => n.tag === "textarea");
        const told = () => {
          const n = one((x) => x.className.includes("fy-other-seat"));
          return n.hidden ? "" : n.textContent;
        };
        const now = () => one((n) => n.tag === "input" && n.value === "now");
        const press = async () => {
          await one((n) => n.tag === "form").dispatch("submit");
          await new Promise((r) => setTimeout(r, 0));
        };
        const published = () => asked.filter((a) => a.op === "msg.publish");

        await list.refreshInbox({ initial: true });
        await one((n) => n.tag === "button" && words(n) === "Reply").dispatch("click");
        now().checked = true;
        await now().dispatch("change");
        box().value = "8080, and restart it";
        await box().dispatch("input");
        assert.equal(told(), "");

        // The name is another computer's; the person is typing, and nothing is drawn yet as they send.
        (dom.doc as { activeElement?: unknown }).activeElement = box();
        objects.set("dev", { seat: "dev", state: "idle", user: "alice", device_name: "box" });
        (list.element as unknown as { contains: () => boolean }).contains = () => true;
        const typedIn = box();
        if (drawn) list.render();
        else await press();
        assert.equal(box(), typedIn, "the box one types in is not made anew");
        assert.equal(published().length, 0, "told first");
        assert.match(told(), /^A new session has this name now: read what you wrote/);
        assert.equal(box().value, "8080, and restart it");
        assert.equal(now().checked, false);
        list.render();
        assert.match(told(), /^A new session has this name now/, "and it stays");

        // Read, "Now" chosen again for this one, drawn anew: it is theirs to send.
        now().checked = true;
        await now().dispatch("change");
        (dom.doc as { activeElement?: unknown }).activeElement = null;
        list.render({ force: true });
        assert.equal(now().checked, true, "not taken back again");
        await press();
        assert.equal(published().length, 1);
        assert.equal(published()[0]?.params["reply_to"], question.message.id);

        // Written again, the list put away: the seat goes, and another session here has the name.
        await list.refreshInbox();
        await one((n) => n.tag === "button" && words(n) === "Reply").dispatch("click");
        box().value = "one more thing";
        await box().dispatch("input");
        assert.equal(told(), "", "to the one that has it now");
        objects.delete("dev");
        list.lookAtSeats();
        objects.set("dev", { ...mine, session_id: "two" });
        list.lookAtSeats();
        list.render({ force: true });
        assert.match(told(), /has this name (now|again)/);
      });

    it("reuses #707 composer for inline reply_to and cross-line New message, paginates older messages, handles delivery refusal revert, and enforces plain-text + 0048 link guardrails", async () => {
      const DRAWER_IDS = [
        "triage-dock",
        "needs-pill",
        "for-you-pill",
        "seat-drawer",
        "drawer-backdrop",
        "drawer-host-ic",
        "drawer-seat-name",
        "drawer-seat-state",
        "drawer-seat-sub",
        "drawer-actions",
        "drawer-question-sec",
        "drawer-health-sec",
        "drawer-bg-sec",
        "drawer-steps-sec",
        "drawer-steps",
        "drawer-result-sec",
        "drawer-detail",
        "drawer-ephemeral-sec",
        "drawer-queue",
        "drawer-queue-cnt",
        "drawer-tab-overview",
        "drawer-tab-transcript",
        "drawer-overview-pane",
        "drawer-transcript-pane",
        "drawer-tx-list",
        "drawer-tx-notice",
        "drawer-tx-badge",
        "drawer-tx-scope",
        "drawer-compose-input",
        "drawer-compose-send",
        "drawer-compose-attach",
        "drawer-compose-turn",
        "drawer-compose-now",
        "drawer-compose-now-note",
        "drawer-compose-perm-note",
        "drawer-compose-warn",
        "drawer-compose-hint",
        "drawer-sent-list",
        "link-confirm-sheet",
        "link-confirm-backdrop",
      ];
      const dom = installFakeDom(DRAWER_IDS);
      try {
        const fleetObjects = new Map<string, Record<string, unknown>>([
          [
            "ios",
            {
              seat: "ios",
              host: "claude-code",
              state: "blocked",
              instance: "1.1",
              device_name: "alice-desktop",
              signals: {
                question: {
                  kind: "question",
                  tool: "ask_question",
                  text: "Window prompt in IDE",
                  options: null,
                },
              },
            },
          ],
          [
            "orch",
            {
              seat: "orch",
              host: "claude-code",
              state: "idle",
              instance: "1.0",
              device_name: "mac",
            },
          ],
        ]);
        const teamObjects = new Map<string, Record<string, unknown>>([
          [
            "my-helper",
            {
              seat: "my-helper",
              host: "codex",
              state: "idle",
              instance: "2.0",
              user: "alice",
              device_name: "mac",
            },
          ],
          [
            "sam-core",
            {
              seat: "sam-core",
              host: "claude-code",
              state: "idle",
              instance: "3.0",
              user: "sam",
              device_name: "sam-mac",
            },
          ],
          ["feishu", { source: "feishu", state: "connected" }],
        ]);
        const pageState: Record<string, unknown> = {
          connected: true,
          me: "alice",
          localDevice: "mac",
          line: "my-fleet",
          lineOrder: ["my-fleet", "team-line"],
          queueSeat: null,
          queueLine: null,
          queueTickets: latestOnly(),
          queueRefresh: { start: () => {}, stop: () => {}, soon: () => {} },
          transcriptId: null,
          transcriptFilter: "chat",
          capabilities: { supportsApiV1: true, version: "0.3.0", presenceKinds: ["passphrase"] },
          sendingUnavailableReason: null,
          cannotAnswerByLine: new Map<string, Set<string>>(),
          knownDeviceNames: new Map<string, string>(),
          rejectedMessages: new Map<
            string,
            { seat: string | null; reason: string; type?: string }
          >(),
          handedMessages: new Map<string, { seat: string | null }>(),
          messages: new Map(),
          status: { objects: fleetObjects },
          allLines: new Map([
            [
              "my-fleet",
              { objects: fleetObjects, messages: new Map(), threads: new Map(), rules: null },
            ],
            [
              "team-line",
              { objects: teamObjects, messages: new Map(), threads: new Map(), rules: null },
            ],
          ]),
          forYouSupported: false,
          forYouCounts: null,
        };

        // Owned seats across lines exclude foreign user seats and sources, and put activeLine first
        const owned = collectOwnedSeatsAcrossLines(
          pageState["allLines"] as never,
          "team-line",
          teamObjects,
          "alice",
        );
        assert.deepEqual(
          owned.map((s) => `${s.line}:${s.seat}`),
          ["team-line:my-helper", "my-fleet:ios", "my-fleet:orch"],
          "seats of the currently viewed line come first",
        );

        const storeRows: RealInboxRow[] = [
          inboxRow({
            id: "01JF0000000000000000000002",
            line: "my-fleet",
            seat: "ios",
            ts: "2026-12-25T09:30:00.000Z",
            mark: "question",
            body: "Which bundle ID? <button>Fake HTML</button> https://docs.example/migration",
          }),
          inboxRow({
            id: "01JF0000000000000000000003",
            line: "team-line",
            seat: "my-helper",
            ts: "2026-12-25T09:40:00.000Z",
            mark: "question",
            body: "Should I archive old logs?",
          }),
          inboxRow({
            id: "01JF0000000000000000000001",
            line: "my-fleet",
            seat: "orch",
            ts: "2026-12-25T08:00:00.000Z",
            mark: "done",
            body: "Older page message loaded via before cursor.",
          }),
        ];
        const markCalls: Array<{ message_ids: string[]; as: string }> = [];
        const publishCalls: Array<{ line: string | null; params: Record<string, unknown> }> = [];
        const logQueryLines: Array<string | null> = [];
        const logEventsByLine = new Map<string, Array<Record<string, unknown>>>();
        let pubSeq = 1;

        const ask = async (
          op: string,
          params: Record<string, unknown> = {},
          line: string | null = null,
        ) => {
          if (op === "person.inbox") {
            const waiting = params["waiting"] === true;
            const before = typeof params["before"] === "string" ? params["before"] : undefined;
            if (waiting) {
              return {
                ok: true,
                result: {
                  messages: storeRows.filter(
                    (r) => r.message.mark === "question" && !r.answered && !r.dismissed,
                  ),
                  next: null,
                },
              };
            }
            if (before !== undefined) {
              return {
                ok: true,
                result: {
                  messages: storeRows.filter((r) => r.message.id < before),
                  next: null,
                },
              };
            }
            // Page 1 returns newest rows (excluding 000001 so 000001 stays on page 2 via before cursor)
            const newest = [...storeRows]
              .filter((r) => r.message.id !== "01JF0000000000000000000001")
              .sort((a, b) => (a.message.id < b.message.id ? 1 : -1));
            return {
              ok: true,
              result: {
                messages: newest,
                next: "01JF0000000000000000000002",
              },
            };
          }
          if (op === "person.mark") {
            const ids = params["message_ids"] as string[];
            const as = String(params["as"]);
            markCalls.push({ message_ids: ids, as });
            for (const id of ids) {
              const row = storeRows.find((r) => r.message.id === id);
              if (row !== undefined) {
                row.read = true;
                if (as === "dismissed") row.dismissed = true;
              }
            }
            return { ok: true, result: {} };
          }
          if (op === "msg.publish") {
            publishCalls.push({ line, params });
            const id = `01JFPUB${String(pubSeq++).padStart(19, "0")}`;
            const replyTo = typeof params["reply_to"] === "string" ? params["reply_to"] : null;
            if (replyTo !== null) {
              const row = storeRows.find((r) => r.message.id === replyTo);
              if (row !== undefined) {
                row.read = true;
                row.answered = true;
              }
            }
            const isRemote = line === "my-fleet" && params["subject"] === "seat.ios";
            return {
              ok: true,
              result: {
                id,
                duplicate: false,
                deliveries: isRemote
                  ? []
                  : [{ seat: String(params["subject"]).slice(5), mode: "turn" }],
                relayed: isRemote,
              },
            };
          }
          if (op === "msg.sent") {
            return { ok: true, result: { state: "taken" } };
          }
          if (op === "rules.show") {
            return { ok: true, result: { rules: {}, cannot_answer: [] } };
          }
          if (op === "log.query") {
            logQueryLines.push(line);
            return {
              ok: true,
              result: { events: logEventsByLine.get(line ?? "") ?? [], next: null },
            };
          }
          return { ok: true, result: [] };
        };

        const drawerCtrl = createSeatDrawerController({
          page: pageState,
          el: (id: string) => dom.el(id) as never,
          ask: ask as never,
          sendWs: () => false,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          draw: () => {},
        });
        const forYouCtrl = createForYouController({
          doc: dom.doc as never,
          page: pageState,
          ask: ask as never,
          drawerCtrl,
          draw: () => {},
        });
        const flush = () => new Promise((r) => setTimeout(r, 0));

        // 1. Legacy fallback: hidden when forYouSupported is false
        forYouCtrl.render();
        assert.equal(forYouCtrl.element.hidden, true);
        renderTriageDock({
          doc: dom.doc as never,
          dockEl: dom.el("triage-dock") as never,
          needsPill: dom.el("needs-pill") as never,
          objects: new Map(),
          threads: new Map(),
          localDevice: "mac",
          archivedAlerts: new Set(),
          otherLineBlockers: [],
          forYouSupported: false,
          forYouCounts: null,
          forYouElement: forYouCtrl.element as never,
          triageOpen: false,
          suppressDock: false,
          activeIndex: 0,
          now: Date.now(),
          onToggleOpen: () => {},
          onClear: () => {},
          onOpenThread: () => {},
          onInspectSeat: () => {},
          onJumpOtherLine: () => {},
        });
        assert.equal(dom.el("needs-pill").hidden, true);

        // 2. Enable 0055 For you and fetch inbox
        pageState["forYouSupported"] = true;
        pageState["forYouCounts"] = { unread: 3, questions: 2 };
        await forYouCtrl.refreshInbox({ initial: true });
        assert.equal(forYouCtrl.element.hidden, false);
        const allText = dom
          .findAll(forYouCtrl.element as never, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(allText.includes(FOR_YOU_DISCLAIMER), "must display session-prose disclaimer");
        assert.ok(
          allText.includes("<button>Fake HTML</button>"),
          "HTML in session prose must render literally as plain text",
        );
        const safeLinkBtns = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.tag === "button" && n.className.includes("safe-link-btn"),
        );
        assert.equal(safeLinkBtns.length, 1, "only 0048 HTTPS link renders as button");
        assert.equal(safeLinkBtns[0]?.attrs["data-safe-link-host"], "docs.example");
        const linkVisibleText = dom
          .findAll(safeLinkBtns[0] as never, (n) => n.tag === "span")
          .map((n) => n.textContent)
          .join("");
        assert.equal(
          linkVisibleText,
          "docs.example",
          "link chip must show exact 0048 host to the letter (never 'docs.examplemigration')",
        );

        // Age lines must pass `now` to `agoText` and never read "NaNd ago"
        const ageNodes = dom.findAll(forYouCtrl.element as never, (n) =>
          n.className.includes("tr-card-age"),
        );
        assert.ok(ageNodes.length >= 2);
        for (const ageNode of ageNodes) {
          assert.equal(
            ageNode.textContent.includes("NaN"),
            false,
            `age must never contain NaN: ${ageNode.textContent}`,
          );
          assert.match(ageNode.textContent, /(?:\d+[smhd] ago|just now)$/);
        }

        // Dedicated top-bar "For you · 2" pill & "For you" placed FIRST when waiting questions > 0
        renderTriageDock({
          doc: dom.doc as never,
          dockEl: dom.el("triage-dock") as never,
          needsPill: dom.el("needs-pill") as never,
          forYouPill: dom.el("for-you-pill") as never,
          objects: fleetObjects,
          threads: new Map(),
          localDevice: "mac",
          archivedAlerts: new Set(),
          otherLineBlockers: [],
          forYouSupported: true,
          forYouCounts: { unread: 3, questions: 2 },
          forYouElement: forYouCtrl.element as never,
          triageOpen: true,
          suppressDock: false,
          activeIndex: 0,
          now: Date.now(),
          onToggleOpen: () => {},
          onClear: () => {},
          onOpenThread: () => {},
          onInspectSeat: () => {},
          onJumpOtherLine: () => {},
        });
        assert.equal(dom.el("for-you-pill").hidden, false);
        const pillText = dom
          .findAll(dom.el("for-you-pill"), () => true)
          .map((n) => n.textContent)
          .join("")
          .trim();
        assert.equal(pillText, "For you · 2");
        const stackWhenWaiting = dom.findAll(
          dom.el("triage-dock"),
          (n) => n.className === "triage-stack",
        )[0];
        assert.equal(
          stackWhenWaiting?.children[1]?.id,
          "for-you-sec",
          "For you stands first right after stack header when questions wait",
        );

        // Changing triage dock counts / signature preserves the exact `.triage-stack` container
        // without detaching or moving `#for-you-sec`
        renderTriageDock({
          doc: dom.doc as never,
          dockEl: dom.el("triage-dock") as never,
          needsPill: dom.el("needs-pill") as never,
          forYouPill: dom.el("for-you-pill") as never,
          objects: fleetObjects,
          threads: new Map(),
          localDevice: "mac",
          archivedAlerts: new Set(),
          otherLineBlockers: [
            { line: "team-line", seat: "my-helper", kind: "failed", detail: "boom" },
          ],
          forYouSupported: true,
          forYouCounts: { unread: 1, questions: 0 },
          forYouElement: forYouCtrl.element as never,
          triageOpen: true,
          suppressDock: false,
          activeIndex: 0,
          now: Date.now(),
          onToggleOpen: () => {},
          onClear: () => {},
          onOpenThread: () => {},
          onInspectSeat: () => {},
          onJumpOtherLine: () => {},
        });
        const stackAfterSigChange = dom.findAll(
          dom.el("triage-dock"),
          (n) => n.className === "triage-stack",
        )[0];
        assert.equal(
          stackAfterSigChange,
          stackWhenWaiting,
          "triage-stack container persists across signature changes so focused For you inputs are never detached",
        );

        // Repeated render() with unchanged state preserves exact DOM nodes (focus & selection intact)
        const replyBtnBeforeDraw = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.tag === "button" && n.className.includes("fy-reply-btn"),
        )[0];
        forYouCtrl.render();
        const replyBtnAfterDraw = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.tag === "button" && n.className.includes("fy-reply-btn"),
        )[0];
        assert.equal(
          replyBtnAfterDraw,
          replyBtnBeforeDraw,
          "unchanged board draw must not rebuild #for-you-sec DOM nodes",
        );

        // 3. Dismiss question #3 ("No answer needed") -> calls person.mark with as: "dismissed"
        const dismissBtns = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.tag === "button" && n.className.includes("fy-dismiss-btn"),
        );
        assert.equal(dismissBtns.length, 2);
        dismissBtns[1]?.dispatch("click");
        await flush();
        assert.deepEqual(markCalls[0], {
          message_ids: ["01JF0000000000000000000003"],
          as: "dismissed",
        });

        // 4. Click Reply on @ios waiting question -> marks read, keeps original question visible,
        //    warns about active window prompt, shares draft with drawerCtrl, sends reply_to
        const replyBtns = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.tag === "button" && n.className.includes("fy-reply-btn"),
        );
        replyBtns[0]?.dispatch("click");
        await flush();
        assert.ok(
          markCalls.some(
            (c) => c.as === "read" && c.message_ids.includes("01JF0000000000000000000002"),
          ),
        );
        const iosCard = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000002",
        )[0];
        assert.ok(iosCard !== undefined);
        const iosCardText = dom
          .findAll(iosCard, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(
          iosCardText.includes("Which bundle ID?"),
          "original question must stay visible alongside inline reply box",
        );
        assert.ok(
          iosCardText.includes("does not answer that prompt"),
          "must warn that replying here does not answer the session's active window prompt",
        );
        const replyTa = dom.findAll(
          iosCard,
          (n) => n.tag === "textarea" && n.className.includes("fy-compose-input"),
        )[0];
        assert.ok(replyTa !== undefined);
        replyTa.value = "Use com.example.app.beta";
        replyTa.dispatch("input");
        assert.equal(
          drawerCtrl.getSeatDraft("my-fleet", "ios"),
          "",
          "inline reply draft is isolated by message.id and never pollutes per-seat New message/drawer draft",
        );
        const replyForm = dom.findAll(iosCard, (n) => n.tag === "form")[0];
        assert.ok(replyForm !== undefined);
        replyForm.dispatch("submit");
        await flush();
        assert.deepEqual(publishCalls[0], {
          line: "my-fleet",
          params: {
            subject: "seat.ios",
            body: "Use com.example.app.beta",
            deliver: "turn",
            reply_to: "01JF0000000000000000000002",
          },
        });
        assert.equal(drawerCtrl.getSeatDraft("my-fleet", "ios"), "");

        // 5. Simulate relay refusal reverting `answered` back to false -> question returns to waiting with refusal reason
        if (storeRows[0] !== undefined) storeRows[0].answered = false;
        (pageState["rejectedMessages"] as Map<string, unknown>).set("01JFPUB0000000000000000001", {
          seat: "ios",
          reason: "the relay refused it: unsupported_target",
          type: "rejected",
        });
        await forYouCtrl.refreshInbox();
        const afterRefusalText = dom
          .findAll(forYouCtrl.element as never, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(
          afterRefusalText.includes("Needs answer"),
          "question returns to waiting state when reply fails to arrive",
        );
        assert.ok(
          afterRefusalText.includes('The batolin on "alice-desktop" does not accept messages'),
          "refusal reason surfaces directly on the For you card",
        );

        // 6. Paginate older messages via `before: next`, open Reply on the older unread item,
        //    and verify `refreshInbox()` (triggered by the read `for_you` push) keeps the older
        //    message AND its open reply box + draft!
        const moreBtn = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.id === "fy-load-more-btn",
        )[0];
        assert.ok(moreBtn !== undefined);
        moreBtn.dispatch("click");
        await flush();
        const olderCard = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000001",
        )[0];
        assert.ok(olderCard !== undefined);
        dom.findAll(olderCard, (n) => n.className.includes("fy-reply-btn"))[0]?.dispatch("click");
        await flush();
        const olderCardOpen = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000001",
        )[0];
        assert.ok(olderCardOpen !== undefined);
        const olderTa = dom.findAll(olderCardOpen, (n) => n.tag === "textarea")[0];
        assert.ok(olderTa !== undefined);
        olderTa.value = "Draft on older loaded message";
        olderTa.dispatch("input");
        await forYouCtrl.refreshInbox();
        const olderCardAfterRefresh = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000001",
        )[0];
        assert.ok(
          olderCardAfterRefresh !== undefined,
          "older paginated message must not disappear when refreshInbox() runs",
        );
        const olderTaAfterRefresh = dom.findAll(
          olderCardAfterRefresh,
          (n) => n.tag === "textarea",
        )[0];
        assert.equal(
          olderTaAfterRefresh?.value,
          "Draft on older loaded message",
          "active reply composer and draft on older message stay open across refreshInbox()",
        );
        dom
          .findAll(olderCardAfterRefresh, (n) => n.className.includes("fy-reply-btn"))[0]
          ?.dispatch("click");
        await flush();

        // 7. Cross-line "New message": starts on "Choose a seat" (no sending without choosing),
        //    and changing seat WHILE focus remains on `<select>` still binds composer to the new seat!
        const newBtn = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.id === "fy-new-msg-btn",
        )[0];
        assert.ok(newBtn !== undefined);
        newBtn.dispatch("click");
        const seatSel = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.id === "fy-new-seat-select",
        )[0];
        assert.ok(seatSel !== undefined);
        assert.equal(seatSel.value, "", "New message must start on empty 'Choose a seat' option");
        assert.equal(seatSel.children[0]?.textContent, "Choose a seat");
        assert.ok(
          seatSel.children[1]?.textContent.startsWith("my-fleet · @"),
          "seats of active line my-fleet come first in picker",
        );
        const initialNewBox = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.className === "fy-new-box",
        )[0];
        assert.ok(initialNewBox !== undefined);
        const unchosenSend = dom.findAll(
          initialNewBox,
          (n) => n.tag === "button" && n.className.includes("fy-send-btn"),
        )[0];
        assert.equal(unchosenSend?.disabled, true, "cannot send before choosing a seat");
        dom.findAll(initialNewBox, (n) => n.tag === "form")[0]?.dispatch("submit");
        await flush();
        assert.equal(publishCalls.length, 1, "submitting without a chosen seat publishes nothing");

        // First pick my-fleet:ios, then keep focus on `<select>` and switch to team-line:my-helper
        seatSel.value = "my-fleet\0ios";
        seatSel.dispatch("change");
        const seatSelAfterFirst = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.id === "fy-new-seat-select",
        )[0];
        assert.ok(seatSelAfterFirst !== undefined);
        (dom.doc as unknown as { activeElement: unknown }).activeElement = seatSelAfterFirst;
        try {
          seatSelAfterFirst.value = "team-line\0my-helper";
          seatSelAfterFirst.dispatch("change");
        } finally {
          (dom.doc as unknown as { activeElement: unknown }).activeElement = null;
        }
        const newBox = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.className === "fy-new-box",
        )[0];
        assert.ok(newBox !== undefined);
        const newTa = dom.findAll(newBox, (n) => n.tag === "textarea")[0];
        assert.ok(newTa !== undefined);
        newTa.value = "Cross-line task from For you";
        newTa.dispatch("input");
        dom.findAll(newBox, (n) => n.tag === "form")[0]?.dispatch("submit");
        await flush();
        assert.deepEqual(publishCalls[1], {
          line: "team-line",
          params: {
            subject: "seat.my-helper",
            body: "Cross-line task from For you",
            deliver: "turn",
          },
        });
        drawerCtrl.openSeatDrawer("my-helper", { line: "team-line" });
        const drawerSentText = dom
          .findAll(dom.el("drawer-sent-list"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(
          drawerSentText.includes("Cross-line task from For you"),
          "message sent from For you New message must appear in that seat's details drawer",
        );
        drawerCtrl.closeDrawer();
        await flush();

        // 7b. Cross-line answer dropped (`not_sent` / `left_line`) while viewing `my-fleet`:
        //     asks `log.query` once for `team-line` and shows exact refusal reason immediately!
        storeRows.push(
          inboxRow({
            id: "01JF0000000000000000000009",
            line: "team-line",
            seat: "my-helper",
            ts: "2026-12-25T09:45:00.000Z",
            mark: "question",
            body: "Cross-line question on team-line?",
          }),
        );
        await forYouCtrl.refreshInbox();
        const teamQCard = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000009",
        )[0];
        assert.ok(teamQCard !== undefined);
        dom.findAll(teamQCard, (n) => n.className.includes("fy-reply-btn"))[0]?.dispatch("click");
        await flush();
        const teamQCardOpen = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000009",
        )[0];
        assert.ok(teamQCardOpen !== undefined);
        const teamReplyTa = dom.findAll(teamQCardOpen, (n) => n.tag === "textarea")[0];
        assert.ok(teamReplyTa !== undefined);
        teamReplyTa.value = "Answer on team-line while viewing my-fleet";
        teamReplyTa.dispatch("input");
        dom.findAll(teamQCardOpen, (n) => n.tag === "form")[0]?.dispatch("submit");
        await flush();
        const teamAnswerMsgId = `01JFPUB${String(pubSeq - 1).padStart(19, "0")}`;
        const teamRow = storeRows.find((r) => r.message.id === "01JF0000000000000000000009");
        if (teamRow !== undefined) teamRow.answered = false;
        logEventsByLine.set("team-line", [
          {
            type: "not_sent",
            message_id: teamAnswerMsgId,
            line: "team-line",
            seat: "my-helper",
            reason: "left_line",
            ts: "2026-12-25T09:46:00.000Z",
          },
        ]);
        logQueryLines.length = 0;
        await forYouCtrl.refreshInbox();
        assert.deepEqual(
          logQueryLines,
          ["team-line"],
          "asks log.query once for the answer's own line when dropped",
        );
        const teamQAfterDrop = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000009",
        )[0];
        const teamDropText = dom
          .findAll(teamQAfterDrop as never, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(
          teamDropText.includes(
            "Not delivered: The message was not sent because this computer left the shared line.",
          ),
          `expected left_line not_sent notice without switching lines, got: ${teamDropText}`,
        );
        dom
          .findAll(teamQAfterDrop as never, (n) => n.className.includes("fy-dismiss-btn"))[0]
          ?.dispatch("click");
        await flush();

        // 7c. Long message link crossing character 240 is never turned into a truncated link button,
        //     and "Mark read" marks ONLY items currently shown (ignoring closed folds & Waiting filter).
        const prefix230 = "A".repeat(230);
        const crossingUrl = "https://docs.example/very-long-migration-guide-path";
        const hostEl = dom.doc.createElement("div");
        renderForYouMessageBody(
          dom.doc as never,
          hostEl as never,
          `${prefix230} ${crossingUrl} trailing text after link`,
          {
            line: "my-fleet",
            seat: "orch",
            openLinkConfirm: drawerCtrl.openLinkConfirm,
          },
          { maxChars: 240 },
        );
        assert.equal(
          dom.findAll(hostEl, (n) => n.className.includes("safe-link-btn")).length,
          0,
          "a link crossing the 240-char preview cut must stay plain text instead of opening a cut URL",
        );
        renderForYouMessageBody(
          dom.doc as never,
          hostEl as never,
          `${prefix230} ${crossingUrl} trailing text after link`,
          {
            line: "my-fleet",
            seat: "orch",
            openLinkConfirm: drawerCtrl.openLinkConfirm,
          },
          { maxChars: null },
        );
        assert.equal(
          dom.findAll(hostEl, (n) => n.className.includes("safe-link-btn")).length,
          1,
          "expanded full message renders the complete link button",
        );

        storeRows.push(
          inboxRow({
            id: "01JF0000000000000000000030",
            line: "my-fleet",
            seat: "orch",
            ts: "2026-12-25T10:10:00.000Z",
            mark: "done",
            body: "Older folded unread message from orch (hidden inside closed fold)",
          }),
          inboxRow({
            id: "01JF0000000000000000000031",
            line: "my-fleet",
            seat: "orch",
            ts: "2026-12-25T10:12:00.000Z",
            mark: "done",
            body: "Newest visible lead unread message from orch",
          }),
        );
        await forYouCtrl.refreshInbox();
        const prevMarkLen = markCalls.length;
        dom
          .findAll(forYouCtrl.element as never, (n) => n.id === "fy-mark-all-read-btn")[0]
          ?.dispatch("click");
        await flush();
        const markedIds = markCalls.slice(prevMarkLen).flatMap((c) => c.message_ids);
        assert.equal(
          markedIds.includes("01JF0000000000000000000031"),
          true,
          "visible lead unread item is marked read",
        );
        assert.equal(
          markedIds.includes("01JF0000000000000000000030"),
          false,
          "unread item hidden inside closed fold must NOT be marked read",
        );

        // 8. Verify side-by-side "All" & "Waiting for you" filter buttons, per-message draft isolation
        //    across two questions from the SAME seat, multi-page `waiting: true` pagination,
        //    `person.mark` failure rollback, `"You have no seats yet."`, and popover setting wording.
        const popSrc = readFileSync(new URL("popovers.js", PAGE), "utf8");
        assert.ok(
          popSrc.includes("Notify me when a session asks me something (without its text)"),
          "settings label matches 0055 exact wording",
        );
        const filterAll = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.id === "fy-filter-all-btn",
        )[0];
        const filterWait = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.id === "fy-filter-waiting-btn",
        )[0];
        assert.equal(filterAll?.textContent, "All");
        assert.equal(filterAll?.attrs["aria-pressed"], "true");
        assert.ok(
          filterWait?.textContent === "Waiting" || filterWait?.textContent?.startsWith("Waiting ("),
          `expected compact Waiting filter label, got ${filterWait?.textContent}`,
        );
        assert.equal(filterWait?.attrs["aria-pressed"], "false");

        // Add a second waiting question from the SAME seat `my-fleet:ios` and test per-message drafts
        storeRows.push(
          inboxRow({
            id: "01JF0000000000000000000004",
            line: "my-fleet",
            seat: "ios",
            ts: "2026-12-25T09:35:00.000Z",
            mark: "question",
            body: "Second question from ios: sign with automatic or manual provisioning?",
          }),
        );
        await forYouCtrl.refreshInbox();

        // Both waiting questions from `my-fleet:ios` (000002 and 000004) are directly visible (unfolded)
        const cardA = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000002",
        )[0];
        const cardB = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000004",
        )[0];
        assert.ok(
          cardA !== undefined && cardB !== undefined,
          "both same-seat waiting questions stand unpacked",
        );

        // Type half an answer on question A, then open question B of the same seat -> B is empty!
        drawerCtrl.setSeatDraft("my-fleet", "ios", "Unrelated New message draft");
        dom.findAll(cardA, (n) => n.className.includes("fy-reply-btn"))[0]?.dispatch("click");
        await flush();
        const cardAAfterOpen = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000002",
        )[0];
        assert.ok(cardAAfterOpen !== undefined);
        // Only one window-prompt warning inside cardAAfterOpen (no duplicate .fy-window-caveat + .drawer-compose-warn)
        assert.equal(
          dom.findAll(cardAAfterOpen, (n) => n.className.includes("fy-window-caveat")).length,
          0,
        );
        assert.equal(
          dom.findAll(cardAAfterOpen, (n) => n.className.includes("drawer-compose-warn")).length,
          1,
        );
        const taA = dom.findAll(cardAAfterOpen, (n) => n.tag === "textarea")[0];
        assert.ok(taA !== undefined);
        assert.equal(
          taA.value,
          "",
          "question A starts empty despite existing per-seat New message draft",
        );
        taA.value = "Half answer for question A";
        taA.dispatch("input");

        // Switch inline reply to question B of the SAME seat `my-fleet:ios`
        const cardBNow = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000004",
        )[0];
        assert.ok(cardBNow !== undefined);
        dom.findAll(cardBNow, (n) => n.className.includes("fy-reply-btn"))[0]?.dispatch("click");
        await flush();
        const cardBAfterOpen = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000004",
        )[0];
        assert.ok(cardBAfterOpen !== undefined);
        const taB = dom.findAll(cardBAfterOpen, (n) => n.tag === "textarea")[0];
        assert.ok(taB !== undefined);
        assert.equal(
          taB.value,
          "",
          "question B must NEVER inherit question A's half-written draft",
        );
        taB.value = "Manual provisioning for B";
        taB.dispatch("input");
        dom.findAll(cardBAfterOpen, (n) => n.tag === "form")[0]?.dispatch("submit");
        await flush();
        assert.deepEqual(publishCalls[publishCalls.length - 1], {
          line: "my-fleet",
          params: {
            subject: "seat.ios",
            body: "Manual provisioning for B",
            deliver: "turn",
            reply_to: "01JF0000000000000000000004",
          },
        });
        assert.equal(
          drawerCtrl.getSeatDraft("my-fleet", "ios"),
          "Unrelated New message draft",
          "sending reply B leaves per-seat New message draft untouched",
        );

        // Re-open question A -> A's half-written draft is still intact!
        const cardAReopen = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000002",
        )[0];
        assert.ok(cardAReopen !== undefined);
        dom.findAll(cardAReopen, (n) => n.className.includes("fy-reply-btn"))[0]?.dispatch("click");
        await flush();
        const cardAReopened = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000002",
        )[0];
        assert.ok(cardAReopened !== undefined);
        const taAReopen = dom.findAll(cardAReopened, (n) => n.tag === "textarea")[0];
        assert.equal(taAReopen?.value, "Half answer for question A");

        // 9. Test `person.mark` failure rollback + multi-page `waiting: true` pagination + `"You have no seats yet."`
        const pagedWaitRows: RealInboxRow[] = [
          inboxRow({
            id: "01JF0000000000000000000103",
            line: "my-fleet",
            seat: "orch",
            ts: "2026-12-25T09:50:00.000Z",
            mark: "question",
            body: "Newest waiting page 1",
          }),
          inboxRow({
            id: "01JF0000000000000000000102",
            line: "my-fleet",
            seat: "orch",
            ts: "2026-12-25T09:30:00.000Z",
            mark: "question",
            body: "Middle waiting page 2",
          }),
          inboxRow({
            id: "01JF0000000000000000000101",
            line: "my-fleet",
            seat: "orch",
            ts: "2026-12-25T09:10:00.000Z",
            mark: "question",
            body: "Oldest waiting page 3",
          }),
        ];
        let failMark = true;
        const emptySeatsPage: Record<string, unknown> = {
          ...pageState,
          status: { objects: new Map() },
          allLines: new Map(),
          forYouSupported: true,
          forYouCounts: { unread: 3, questions: 3 },
        };
        const pagedAsk = async (op: string, params: Record<string, unknown> = {}) => {
          if (op === "person.inbox") {
            if (params["waiting"] === true) {
              const b = params["before"];
              if (b === undefined) {
                return {
                  ok: true,
                  result: { messages: [pagedWaitRows[0]], next: "01JF0000000000000000000103" },
                };
              }
              if (b === "01JF0000000000000000000103") {
                return {
                  ok: true,
                  result: { messages: [pagedWaitRows[1]], next: "01JF0000000000000000000102" },
                };
              }
              return { ok: true, result: { messages: [pagedWaitRows[2]], next: null } };
            }
            return { ok: true, result: { messages: [pagedWaitRows[0]], next: null } };
          }
          if (op === "person.mark" && failMark) {
            return { ok: false, error: { code: "disconnected", message: "lost connection" } };
          }
          return { ok: true, result: {} };
        };
        const pagedCtrl = createForYouController({
          doc: dom.doc as never,
          page: emptySeatsPage,
          drawerCtrl,
          draw: () => {},
          ask: pagedAsk as never,
        });
        await pagedCtrl.refreshInbox({ initial: true });
        const pagedCards = dom.findAll(
          pagedCtrl.element as never,
          (n) => typeof n.dataset["forYouId"] === "string",
        );
        assert.deepEqual(
          pagedCards.map((c) => c.dataset["forYouId"]),
          [
            "01JF0000000000000000000101",
            "01JF0000000000000000000102",
            "01JF0000000000000000000103",
          ],
          "follows `waiting: true` `before: next` to the end so the oldest waiting question stands first",
        );

        // When capped before reaching `next === null`, reports exact count of older waiting questions
        const cappedCtrl = createForYouController({
          doc: dom.doc as never,
          page: emptySeatsPage,
          drawerCtrl,
          maxWaitingPages: 2,
          draw: () => {},
          ask: pagedAsk as never,
        });
        await cappedCtrl.refreshInbox({ initial: true });
        const cappedText = dom
          .findAll(cappedCtrl.element as never, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(cappedText.includes("1 older question waiting for your answer"));

        // Failing `person.mark` ("No answer needed") rolls back dismissed & read state
        dom
          .findAll(pagedCtrl.element as never, (n) => n.className.includes("fy-dismiss-btn"))[0]
          ?.dispatch("click");
        await flush();
        const rolledBackCard = dom.findAll(
          pagedCtrl.element as never,
          (n) => n.dataset["forYouId"] === "01JF0000000000000000000101",
        )[0];
        assert.ok(rolledBackCard?.className.includes("is-unread"), "failed mark rolls back read");
        assert.ok(
          rolledBackCard?.className.includes("is-waiting"),
          "failed mark rolls back dismissed",
        );

        // Empty owned seats shows exact copy "You have no seats yet."
        dom
          .findAll(pagedCtrl.element as never, (n) => n.id === "fy-new-msg-btn")[0]
          ?.dispatch("click");
        const emptyNewText = dom
          .findAll(pagedCtrl.element as never, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(emptyNewText.includes("You have no seats yet."));
        failMark = false;
      } finally {
        dom.restore();
      }
    });

    it("normalizes local.status.not_delivered, escapes control/bidi/quotes, and preserves unknown future reasons (#996)", () => {
      assert.deepEqual(normalizeLocalNotDelivered(undefined), { count: 0, messages: [] });
      assert.deepEqual(normalizeLocalNotDelivered(null), { count: 0, messages: [] });
      assert.deepEqual(normalizeLocalNotDelivered({ count: 0, messages: [] }), {
        count: 0,
        messages: [],
      });
      assert.deepEqual(normalizeLocalNotDelivered({ count: -1, messages: [] }), {
        count: 0,
        messages: [],
      });

      const snippet = formatNotDeliveredFirstLine('  first "quoted"\u202e\x07 line\nsecond line  ');
      assert.equal(snippet, '"first \\"quoted\\"⟨U+202E⟩␇ line"');

      const longLine = "a".repeat(75);
      const clipped = formatNotDeliveredFirstLine(longLine);
      assert.equal(clipped, `"${"a".repeat(59)}…"`);

      const baseNow = Date.parse("2026-12-27T12:00:00.000Z");
      assert.equal(formatNotDeliveredAge("2026-12-27T11:59:58.500Z", baseNow), "1.5 s");
      assert.equal(formatNotDeliveredAge("2026-12-27T11:59:48.000Z", baseNow), "12 s");
      assert.equal(formatNotDeliveredAge("2026-12-27T11:57:00.000Z", baseNow), "3 min");
      assert.equal(formatNotDeliveredAge("2026-12-27T10:00:00.000Z", baseNow), "2 h");
      assert.equal(formatNotDeliveredAge("2026-12-24T12:00:00.000Z", baseNow), "3 d");

      const parsed = normalizeLocalNotDelivered(
        {
          count: 3,
          messages: [
            {
              message_id: "01JFND1",
              line: "my-fleet",
              seat: "gone-seat",
              written: "2026-12-27T11:45:00.000Z",
              at: "2026-12-27T11:50:00.000Z",
              why: "seat_gone",
              body: "hello\nworld",
            },
            {
              message_id: "01JFND2",
              line: "team-line",
              seat: "future-seat",
              written: "2026-12-27T11:30:00.000Z",
              at: "2026-12-27T11:31:00.000Z",
              why: "future_reason_v9",
              body: "still shown without reason",
            },
            {
              message_id: "01JFBAD",
              line: "BAD LINE!",
              seat: "ok",
              written: "2026-12-27T11:00:00.000Z",
              at: "2026-12-27T11:01:00.000Z",
              why: "refused",
              body: "rejected invalid wire name",
            },
          ],
        },
        baseNow,
      );
      assert.equal(parsed.count, 3);
      assert.equal(parsed.messages.length, 2);
      assert.equal(parsed.messages[0]?.whyText, NOT_DELIVERED_REASONS.seat_gone);
      assert.equal(parsed.messages[0]?.snippet, '"hello"');
      assert.equal(
        parsed.messages[1]?.whyText,
        null,
        "unknown future why omits reason text while keeping the row",
      );

      // Entries whose `at` is older than 24h are dropped and lower `count` with them
      const aged = normalizeLocalNotDelivered(
        {
          count: 5,
          messages: [
            {
              message_id: "01JFFRESH",
              line: "my-fleet",
              seat: "fresh",
              written: new Date(baseNow - 25 * 3600_000).toISOString(),
              at: new Date(baseNow - NOT_DELIVERED_WINDOW_MS + 60_000).toISOString(),
              why: "too_long",
              body: "given up 23h59m ago",
            },
            {
              message_id: "01JFOLD",
              line: "my-fleet",
              seat: "old",
              written: new Date(baseNow - 26 * 3600_000).toISOString(),
              at: new Date(baseNow - NOT_DELIVERED_WINDOW_MS - 1_000).toISOString(),
              why: "seat_gone",
              body: "given up 24h01s ago",
            },
          ],
        },
        baseNow,
      );
      assert.equal(aged.count, 1, "expired item and older overflow drop out of count");
      assert.equal(aged.messages.length, 1);
      assert.equal(aged.messages[0]?.messageId, "01JFFRESH");

      const allExpired = normalizeLocalNotDelivered(
        {
          count: 1,
          messages: [
            {
              message_id: "01JFOLD2",
              line: "my-fleet",
              seat: "old",
              written: new Date(baseNow - 26 * 3600_000).toISOString(),
              at: new Date(baseNow - NOT_DELIVERED_WINDOW_MS - 1).toISOString(),
              why: "seat_gone",
              body: "expired",
            },
          ],
        },
        baseNow,
      );
      assert.deepEqual(allExpired, { count: 0, messages: [] });

      // mergeLocalNotDelivered updates only `not_delivered` without overwriting other fields
      const merged = mergeLocalNotDelivered(
        {
          current_line: "my-fleet",
          left_lines: [{ line: "team-line", owner: "sam", at: "2026-12-27T11:55:00.000Z" }],
          ending_lines: [{ line: "old-line", at: "2026-12-27T11:50:00.000Z" }],
          not_delivered: { count: 0, messages: [] },
        },
        { count: 1, messages: [] },
      );
      assert.equal(merged["current_line"], "my-fleet");
      assert.deepEqual(merged["left_lines"], [
        { line: "team-line", owner: "sam", at: "2026-12-27T11:55:00.000Z" },
      ]);
      assert.deepEqual(merged["ending_lines"], [
        { line: "old-line", at: "2026-12-27T11:50:00.000Z" },
      ]);
      assert.deepEqual(merged["not_delivered"], { count: 1, messages: [] });

      const removedField = mergeLocalNotDelivered(merged, undefined);
      assert.equal(Object.hasOwn(removedField, "not_delivered"), false);
      assert.equal(removedField["current_line"], "my-fleet");
    });

    it("renders real SQLite local.status.not_delivered inside For you (even with empty inbox), folds >3, shows log overflow, and refreshes on demand (#996)", async (t) => {
      const w = await world(t);
      const op = await w.open();
      const rawDb = (s: Store) =>
        (
          s as unknown as {
            db: { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } };
          }
        ).db;
      const write = async (seat: string, body: string) =>
        okRes(await op.request("msg.publish", { subject: `seat.${seat}`, body }))["id"] as string;

      const dev = await w.seat("dev");
      for (const s of ["ops", "shut", "gone", "old", "bulk"]) await w.seat(s);

      const dom = installFakeDom([
        "triage-dock",
        "needs-pill",
        "for-you-pill",
        "seat-drawer",
        "drawer-backdrop",
      ]);
      try {
        let localStatusCalls = 0;
        let openDrawerCalls = 0;
        const pageState: Record<string, unknown> = {
          connected: true,
          line: "default",
          current: "default",
          me: "alice",
          localDevice: "this",
          forYouSupported: true,
          forYouCounts: { unread: 0, questions: 0 },
          localRawStatus: okRes(await op.request("local.status")),
          capabilities: { supportsApiV1: true },
          status: { objects: new Map() },
          allLines: new Map(),
          lineOrder: ["default"],
        };

        const ask = async (opName: string) => {
          if (opName === "local.status") {
            localStatusCalls += 1;
            return await op.request("local.status");
          }
          if (opName === "person.inbox") {
            return { ok: true, result: { messages: [], next: null } };
          }
          return { ok: true, result: {} };
        };

        const textInside = (node: unknown) =>
          dom
            .findAll(node as never, () => true)
            .map((n) => n.textContent)
            .join("")
            .trim();

        const fyCtrl = createForYouController({
          doc: dom.doc as never,
          page: pageState,
          ask: ask as never,
          onNotDelivered: (nextNotDelivered) => {
            pageState["localRawStatus"] = mergeLocalNotDelivered(
              pageState["localRawStatus"] as Record<string, unknown>,
              nextNotDelivered,
            );
            fyCtrl.syncNotDeliveredExpiry();
            fyCtrl.render();
          },
          drawerCtrl: {
            getSeatDraft: () => "",
            setSeatDraft: () => {},
            isSeatInFlight: () => false,
            syncComposerRules: () => {},
            getSentOutcome: () => ({ state: "queued", text: "" }),
            publishToSeat: async () => ({
              ok: true,
              messageId: null,
              relayed: false,
              limitNotice: null,
              errorText: null,
            }),
            openLinkConfirm: () => {},
            openSeatDrawer: () => {
              openDrawerCalls += 1;
            },
            enterSeatAction: () => {},
          },
          draw: () => {},
        });

        await fyCtrl.refreshInbox({ initial: true });
        fyCtrl.render();
        assert.equal(
          dom.findAll(fyCtrl.element as never, (n) => n.id === "fy-not-delivered").length,
          0,
          "Not delivered stays hidden when count is 0",
        );

        // Older local process omitting `not_delivered`: hidden cleanly
        pageState["localRawStatus"] = { current_line: "default" };
        fyCtrl.render({ force: true });
        assert.equal(
          dom.findAll(fyCtrl.element as never, (n) => n.id === "fy-not-delivered").length,
          0,
        );

        // Produce excluded outcomes (`queue.drop`, `handed`, and seat-authored) + all 5 real `why` reasons
        const droppedId = await write("ops", "taken out by queue.drop");
        okRes(await op.request("queue.drop", { seat: "ops", message_ids: [droppedId] }));
        const handedId = await write("gone", "already handed into session");
        w.store.appendEvent({
          ts: new Date().toISOString(),
          type: "handed",
          line: "default",
          seat: "gone",
          subject: "seat.gone",
          message_id: handedId,
        });
        okRes(
          await dev.request("msg.publish", { subject: "seat.gone", body: "from another seat" }),
        );

        const oldId = await write("old", "expired in queue");
        rawDb(w.store)
          .prepare("UPDATE messages SET ts = ? WHERE id = ?")
          .run(new Date(Date.now() - 15 * 24 * 3600_000).toISOString(), oldId);
        assert.ok(w.local.messages);
        new Cleanup({
          store: w.store,
          messages: w.local.messages,
          now: Date.now,
          retention: () => ({
            dedup_days: 14,
            log_days: 14,
            history_messages: 200,
            history_days: 30,
          }),
        }).run();

        const disallowedId = await write("shut", "blocked by updated rules");
        w.store.appendEvent({
          ts: new Date().toISOString(),
          type: "rejected",
          line: "default",
          seat: "shut",
          subject: "seat.shut",
          message_id: disallowedId,
          reason: "the rules no longer allow this seat to receive it",
        });

        const putRelay = (body: string) => {
          const message = {
            id: ulid(),
            line: "default",
            ts: new Date().toISOString(),
            body,
            subject: "seat.remote",
            from: { kind: "person", user: null },
            origin: "person",
            deliver: "turn",
            reply_to: null,
            refs: [],
            sig: null,
          } as never as NonNullable<ReturnType<Store["getMessage"]>>;
          w.store.accept(message, []);
          return message;
        };
        w.local.messages.relayOutcome({
          kind: "left",
          message: putRelay("left line before relay"),
          why: "left_line",
        });
        w.local.messages.relayOutcome({
          kind: "rejected",
          message: putRelay("refused by remote hub"),
          reason: "queue_full",
        });

        await write("gone", 'gone target "quote"\u202e\nignored second line');
        okRes(await op.request("seat.unregister", { seat: "gone" }));

        // Coalesced refresh via `refreshNotDelivered()` picks up all 5 undelivered messages
        // even though `person.inbox` has 0 items (5 concurrent calls coalesce to 1 in-flight + 1 trailing).
        await Promise.all([
          fyCtrl.refreshNotDelivered(),
          fyCtrl.refreshNotDelivered(),
          fyCtrl.refreshNotDelivered(),
          fyCtrl.refreshNotDelivered(),
          fyCtrl.refreshNotDelivered(),
        ]);
        assert.equal(
          localStatusCalls,
          2,
          "5 concurrent refreshNotDelivered calls coalesce to 1 active + 1 trailing",
        );

        const ndBox = dom.findAll(fyCtrl.element as never, (n) => n.id === "fy-not-delivered")[0];
        assert.ok(ndBox !== undefined, "Not delivered renders even when person.inbox is empty");
        const titleText =
          dom.findAll(ndBox, (n) => n.className === "fy-nd-title")[0]?.textContent ?? "";
        assert.equal(titleText, "In the last 24 hours, 5 messages you wrote did not get there:");

        const initialRows = dom.findAll(ndBox, (n) => n.className === "fy-nd-row");
        assert.equal(initialRows.length, NOT_DELIVERED_SHOWN_DEFAULT);
        assert.equal(
          dom.findAll(
            ndBox,
            (n) =>
              n.className === "fy-nd-row" && dom.findAll(n, (c) => c.tag === "button").length > 0,
          ).length,
          0,
          "target rows must be read-only with zero dead drawer buttons",
        );
        assert.equal(openDrawerCalls, 0);

        const toggleBtn = dom.findAll(ndBox, (n) => n.id === "fy-nd-toggle-btn")[0];
        assert.equal(toggleBtn?.textContent, "Show 2 more");
        toggleBtn?.dispatch("click");

        const expandedBox = dom.findAll(
          fyCtrl.element as never,
          (n) => n.id === "fy-not-delivered",
        )[0];
        assert.ok(expandedBox !== undefined);
        const allRows = dom.findAll(expandedBox, (n) => n.className === "fy-nd-row");
        assert.equal(allRows.length, 5);
        const allText = textInside(expandedBox);
        assert.ok(!allText.includes("taken out by queue.drop"), "queue.drop excluded");
        assert.ok(!allText.includes("already handed into session"), "handed excluded");
        assert.ok(!allText.includes("from another seat"), "seat-authored excluded");
        assert.ok(!allText.includes("ignored second line"), "second line omitted");
        assert.ok(allText.includes("default:gone"));
        assert.ok(allText.includes('"gone target \\"quote\\"⟨U+202E⟩"'));
        assert.ok(allText.includes(NOT_DELIVERED_REASONS.seat_gone));
        assert.ok(allText.includes(NOT_DELIVERED_REASONS.not_allowed));
        assert.ok(allText.includes(NOT_DELIVERED_REASONS.too_long));
        assert.ok(allText.includes(NOT_DELIVERED_REASONS.left));
        assert.ok(allText.includes(NOT_DELIVERED_REASONS.refused));

        // Top-bar `#for-you-pill` vs `#needs-pill`: quiet `.has-not-delivered` when 0 inbox items,
        // and zero inflation of `#needs-pill` decision count!
        const dockZero = renderTriageDock({
          doc: dom.doc as never,
          dockEl: dom.el("triage-dock") as never,
          needsPill: dom.el("needs-pill") as never,
          forYouPill: dom.el("for-you-pill") as never,
          objects: new Map(),
          threads: new Map(),
          localDevice: "this",
          archivedAlerts: new Set(),
          otherLineBlockers: [],
          forYouSupported: true,
          forYouCounts: { unread: 0, questions: 0 },
          notDeliveredCount: 5,
          forYouElement: fyCtrl.element as never,
          triageOpen: false,
          suppressDock: false,
          activeIndex: 0,
          now: Date.now(),
          onToggleOpen: () => {},
          onClear: () => {},
          onOpenThread: () => {},
          onInspectSeat: () => {},
          onJumpOtherLine: () => {},
        });
        assert.equal(dockZero.totalAllLines, 0, "not_delivered must never inflate needs-pill");
        assert.equal(dom.el("needs-pill").hidden, true);
        assert.equal(textInside(dom.el("for-you-pill")), "For you · 5 not delivered");
        assert.equal(dom.el("for-you-pill").classList.contains("has-not-delivered"), true);
        assert.equal(dom.el("for-you-pill").classList.contains("has-waiting"), false);

        // When waiting questions exist, `#for-you-pill` preserves `For you · N` and notes undelivered in title
        renderTriageDock({
          doc: dom.doc as never,
          dockEl: dom.el("triage-dock") as never,
          needsPill: dom.el("needs-pill") as never,
          forYouPill: dom.el("for-you-pill") as never,
          objects: new Map(),
          threads: new Map(),
          localDevice: "this",
          archivedAlerts: new Set(),
          otherLineBlockers: [],
          forYouSupported: true,
          forYouCounts: { unread: 1, questions: 2 },
          notDeliveredCount: 5,
          forYouElement: fyCtrl.element as never,
          triageOpen: false,
          suppressDock: false,
          activeIndex: 0,
          now: Date.now(),
          onToggleOpen: () => {},
          onClear: () => {},
          onOpenThread: () => {},
          onInspectSeat: () => {},
          onJumpOtherLine: () => {},
        });
        assert.equal(textInside(dom.el("for-you-pill")), "For you · 2");
        assert.equal(dom.el("for-you-pill").classList.contains("has-waiting"), true);
        assert.equal(dom.el("for-you-pill").classList.contains("has-not-delivered"), false);
        assert.match(dom.el("for-you-pill").title, /5 not delivered/);

        // >20 undelivered messages: `local.status` caps `messages` at 20 while `count` is 25,
        // rendering `and 5 more: batolin log` after scheduled refresh!
        for (let i = 0; i < 20; i++) await write("bulk", `bulk message ${i}`);
        okRes(await op.request("seat.unregister", { seat: "bulk" }));
        fyCtrl.scheduleNotDeliveredRefresh(5);
        const readOverflowBox = () =>
          dom.findAll(fyCtrl.element as never, (n) => n.id === "fy-not-delivered")[0];
        const readOverflowRows = () => {
          const box = readOverflowBox();
          return box === undefined ? [] : dom.findAll(box, (n) => n.className === "fy-nd-row");
        };
        await waitUntil(
          () => readOverflowRows().length === 20,
          "20 not-delivered rows after scheduled refresh",
        );

        const overflowBox = readOverflowBox();
        assert.ok(overflowBox !== undefined);
        const overflowRows = readOverflowRows();
        assert.equal(overflowRows.length, 20);
        const moreNote = dom.findAll(overflowBox, (n) => n.className.includes("fy-nd-more"))[0];
        assert.equal(moreNote?.textContent, "and 5 more: batolin log");
      } finally {
        dom.restore();
      }
    });

    it("expires not_delivered entries automatically after 24h by `at` and preserves newer local.follow fields across refreshNotDelivered (#996)", async () => {
      const dom = installFakeDom(["triage-dock", "needs-pill", "for-you-pill"]);
      try {
        let fakeNow = Date.parse("2026-12-28T12:00:00.000Z");
        let drawCalls = 0;
        let releaseLocalStatus!: (v: unknown) => void;
        const pageState: Record<string, unknown> = {
          connected: true,
          line: "default",
          current: "default",
          me: "alice",
          localDevice: "this",
          forYouSupported: true,
          forYouCounts: { unread: 0, questions: 0 },
          localRawStatus: {
            current_line: "default",
            left_lines: [],
            ending_lines: [],
            not_delivered: {
              count: 2,
              messages: [
                {
                  message_id: "01JFSTAY",
                  line: "my-fleet",
                  seat: "fresh",
                  written: new Date(fakeNow - 3600_000).toISOString(),
                  at: new Date(fakeNow - 1800_000).toISOString(),
                  why: "seat_gone",
                  body: "stays within 24h",
                },
                {
                  message_id: "01JFSOON",
                  line: "my-fleet",
                  seat: "expiring",
                  written: new Date(fakeNow - NOT_DELIVERED_WINDOW_MS - 60_000).toISOString(),
                  at: new Date(fakeNow - NOT_DELIVERED_WINDOW_MS + 15).toISOString(),
                  why: "too_long",
                  body: "expires in 15ms",
                },
              ],
            },
          },
          capabilities: { supportsApiV1: true },
          status: { objects: new Map() },
          allLines: new Map(),
          lineOrder: ["default"],
        };

        const fyCtrl = createForYouController({
          doc: dom.doc as never,
          page: pageState,
          now: () => fakeNow,
          ask: (async (opName: string) => {
            if (opName === "local.status") {
              return await new Promise((resolve) => {
                releaseLocalStatus = resolve;
              });
            }
            return { ok: true, result: { messages: [], next: null } };
          }) as never,
          drawerCtrl: {
            getSeatDraft: () => "",
            setSeatDraft: () => {},
            isSeatInFlight: () => false,
            syncComposerRules: () => {},
            getSentOutcome: () => ({ state: "queued", text: "" }),
            publishToSeat: async () => ({
              ok: true,
              messageId: null,
              relayed: false,
              limitNotice: null,
              errorText: null,
            }),
            openLinkConfirm: () => {},
            openSeatDrawer: () => {},
            enterSeatAction: () => {},
          },
          draw: () => {
            drawCalls += 1;
          },
        });

        fyCtrl.render();
        assert.equal(fyCtrl.syncNotDeliveredExpiry(fakeNow), 2);
        const beforeTitle =
          dom.findAll(fyCtrl.element as never, (n) => n.className === "fy-nd-title")[0]
            ?.textContent ?? "";
        assert.equal(beforeTitle, "In the last 24 hours, 2 messages you wrote did not get there:");

        // Advance clock past 24h for `01JFSOON` and let the scheduled expiry timer fire
        fakeNow += 50;
        await waitUntil(() => drawCalls >= 1, "not_delivered expiry timer to trigger redraw");
        assert.ok(drawCalls >= 1, "expiry timer triggers redraw to update top-bar pill too");
        assert.equal(fyCtrl.syncNotDeliveredExpiry(fakeNow), 1);
        const afterOneTitle =
          dom.findAll(fyCtrl.element as never, (n) => n.className === "fy-nd-title")[0]
            ?.textContent ?? "";
        assert.equal(afterOneTitle, "In the last 24 hours, 1 message you wrote did not get there:");
        assert.equal(
          dom.findAll(fyCtrl.element as never, (n) => n.className === "fy-nd-row").length,
          1,
        );

        // Advance clock past 24h for the remaining entry -> count drops to 0 and section disappears
        fakeNow += NOT_DELIVERED_WINDOW_MS;
        fyCtrl.render();
        assert.equal(fyCtrl.syncNotDeliveredExpiry(fakeNow), 0);
        assert.equal(
          dom.findAll(fyCtrl.element as never, (n) => n.id === "fy-not-delivered").length,
          0,
          "not_delivered section disappears once all items age past 24h",
        );

        // Start refreshNotDelivered(), then receive a fresher local.follow update while in flight:
        // resolving the older local.status reply must merge ONLY `not_delivered`!
        const refreshTask = fyCtrl.refreshNotDelivered();
        pageState["localRawStatus"] = {
          ...(pageState["localRawStatus"] as Record<string, unknown>),
          current_line: "team-line",
          left_lines: [{ line: "team-line", owner: "sam", at: new Date(fakeNow).toISOString() }],
          ending_lines: [{ line: "old-line", at: new Date(fakeNow).toISOString() }],
        };
        releaseLocalStatus({
          ok: true,
          result: {
            current_line: "stale-line",
            left_lines: [],
            ending_lines: [],
            not_delivered: {
              count: 1,
              messages: [
                {
                  message_id: "01JFMERGED",
                  line: "my-fleet",
                  seat: "gone",
                  written: new Date(fakeNow - 5_000).toISOString(),
                  at: new Date(fakeNow - 1_000).toISOString(),
                  why: "seat_gone",
                  body: "merged safely",
                },
              ],
            },
          },
        });
        await refreshTask;

        const finalLocal = pageState["localRawStatus"] as Record<string, unknown>;
        assert.equal(finalLocal["current_line"], "team-line", "fresher current_line preserved");
        assert.deepEqual(
          finalLocal["left_lines"],
          [{ line: "team-line", owner: "sam", at: new Date(fakeNow).toISOString() }],
          "fresher local.follow left_lines must not be clobbered by stale local.status reply",
        );
        assert.deepEqual(
          finalLocal["ending_lines"],
          [{ line: "old-line", at: new Date(fakeNow).toISOString() }],
          "fresher local.follow ending_lines must not be clobbered by stale local.status reply",
        );
        assert.equal(fyCtrl.syncNotDeliveredExpiry(fakeNow), 1);
      } finally {
        dom.restore();
      }
    });
  });

  it("matches Threads recipient box (#composer-to-label) to the chosen thread's seat or none (#753)", () => {
    const dom = installFakeDom([
      "tasks-status-pills",
      "tasks-coverage",
      "tasks",
      "board-threads-drawer",
      "board-threads-count",
      "board-threads-expand",
      "thread-head",
      "thread-body",
      "thread-jump-rail",
      "btd-context-strip",
      "btd-people-row",
      "btd-refs-details",
      "btd-refs-badge",
      "rel-map",
      "rel-list",
      "participants",
      "composer-to",
      "composer-to-btn",
      "composer-to-label",
      "composer-cc-wrap",
      "composer-now-mode",
      "composer-text",
      "composer-send",
      "composer-note",
      "composer-guard",
      "composer-risks",
    ]);
    try {
      const states = new Map<string, Record<string, unknown>>([
        ["api", { seat: "api", instance: "1.0", state: "idle" }],
        ["copy", { seat: "copy", instance: "1.0", state: "idle" }],
        ["orch", { seat: "orch", instance: "1.0", state: "working" }],
      ]);
      const messages = new Map<string, Record<string, unknown>>([
        [
          "01JTH1",
          {
            id: "01JTH1",
            ts: "2026-12-25T10:00:00Z",
            subject: "seat.copy",
            from: { kind: "seat", name: "orch" },
            origin: "session",
            reply_to: null,
            refs: [],
            body: "Draft landing page headline",
          },
        ],
        [
          "01JTH2",
          {
            id: "01JTH2",
            ts: "2026-12-25T10:12:00Z",
            subject: "person.alice",
            from: { kind: "seat", name: "orch" },
            origin: "session",
            mark: "question",
            reply_to: null,
            refs: [],
            body: "Approve release schedule?",
          },
        ],
        [
          "01JTH3",
          {
            id: "01JTH3",
            ts: "2026-12-25T10:02:00Z",
            subject: "person.local",
            from: { kind: "source", name: "disk-watch" },
            origin: "external",
            reply_to: null,
            refs: [],
            body: "Disk usage above 90%",
          },
        ],
      ]);

      assert.equal(resolveThreadTargetSeat(null, ["api", "copy", "orch"]), null);

      const pageState: Record<string, unknown> = {
        line: "my-fleet",
        status: { objects: states },
        messages,
        threads: new Map(),
        closedThreads: new Set<string>(),
        knownDeviceNames: new Set<string>(),
        rejectedMessages: new Map(),
        rules: null,
        localDevice: "mac",
        me: "alice",
        selectedThread: null,
        selectedExplicit: false,
        collabSearch: "",
        collabStatus: "all",
      };
      const ctrl = createCollabViewController({
        page: pageState,
        el: (id) => dom.el(id) as never,
        effectiveHiddenAlertKeys: () => new Set(),
        enterSeatAction: async () => {},
        clearSeat: async () => {},
        openSeatDrawer: () => {},
        closeThreadLocally: () => {},
        draw: () => ctrl.renderCollabView(Date.parse("2026-12-25T10:15:00Z")),
      });

      const noteButtonText = () =>
        dom.findAll(dom.el("composer-note"), (n) => n.tag === "button")[0]?.textContent ?? "";

      // 1. Auto-selected thread on initial open (`01JTH2`, from `@orch` -> `person.alice`): must show `@orch`, not `@api`
      ctrl.renderCollabView(Date.parse("2026-12-25T10:15:00Z"));
      assert.equal(dom.el("composer-to-label").textContent, "@orch");
      assert.equal(noteButtonText(), "Open @orch details");

      // 2. Selecting `01JTH1` (`orch` -> `seat.copy`) updates both `#composer-to-label` and button to `@copy`
      ctrl.selectThread("01JTH1", true);
      assert.equal(dom.el("composer-to-label").textContent, "@copy");
      assert.equal(noteButtonText(), "Open @copy details");

      // Named seat in Threads recipient picker puts `@seat` address FIRST, then quoted name (`@copy "Copywriter"`)
      states.set("copy", { seat: "copy", instance: "1.0", state: "idle", title: "Copywriter" });
      ctrl.renderCollabView(Date.parse("2026-12-25T10:15:00Z"));
      assert.equal(dom.el("composer-to-label").textContent, '@copy "Copywriter"');
      assert.equal(noteButtonText(), 'Open @copy "Copywriter" details');

      // 3. Selecting source-only thread `01JTH3` (`disk-watch` -> `person.local`) names no seat (`—`) instead of `@api`,
      //    and hides empty `#btd-refs-details` when there are zero parent/child refs and zero shared-seat overlaps.
      ctrl.selectThread("01JTH3", true);
      assert.equal(dom.el("composer-to-label").textContent, "—");
      assert.equal(noteButtonText(), "");
      assert.equal(dom.el("btd-refs-details").hidden, true);

      // Adding a child ref thread (`refs: ["01JTH3"]`) un-hides `#btd-refs-details` and updates `#btd-refs-badge`.
      messages.set("01JTH4", {
        id: "01JTH4",
        ts: "2026-12-25T10:13:00Z",
        subject: "seat.api",
        from: { kind: "seat", name: "orch" },
        origin: "session",
        reply_to: null,
        refs: ["01JTH3"],
        body: "Clean up old build artifacts after disk alert",
      });
      ctrl.renderCollabView(Date.parse("2026-12-25T10:15:00Z"));
      assert.equal(dom.el("btd-refs-details").hidden, false);
      assert.equal(dom.el("btd-refs-badge").hidden, false);
      assert.equal(dom.el("btd-refs-badge").textContent, "1");

      // 4. Board-docked Threads drawer syncs highlightedThread, mobile detail pane, clickable participant seat pills,
      //    and width / expand helpers.
      const openedSeats: string[] = [];
      pageState["boardThreadsOpen"] = true;
      pageState["boardThreadsMobilePane"] = "list";
      const boardCtrl = createCollabViewController({
        page: pageState,
        el: (id) => dom.el(id) as never,
        effectiveHiddenAlertKeys: () => new Set(),
        enterSeatAction: async () => {},
        clearSeat: async () => {},
        openSeatDrawer: (s) => openedSeats.push(s),
        closeThreadLocally: () => {},
        draw: () => boardCtrl.renderCollabView(Date.parse("2026-12-25T10:15:00Z")),
      });
      boardCtrl.selectThread("01JTH1", true);
      assert.equal(pageState["highlightedThread"], "01JTH1");
      assert.equal(dom.el("board-threads-drawer").getAttribute("data-mobile-pane"), "detail");
      assert.equal(dom.el("board-threads-count").textContent, "3");
      const partBtns = dom.findAll(
        dom.el("participants"),
        (n) => n.tag === "button" && n.getAttribute("data-participant-seat") !== null,
      );
      assert.ok(partBtns.length >= 2, "expected clickable seat participant pills");
      partBtns[0]?.dispatch("click");
      assert.equal(openedSeats.length, 1);

      assert.equal(parseBoardThreadsWidthPref(null, 1440), null);
      assert.equal(parseBoardThreadsWidthPref("", 1440), null);
      assert.equal(parseBoardThreadsWidthPref("not-a-number", 1440), null);
      assert.equal(clampBoardThreadsWidth(300, 1440), 480);
      assert.equal(clampBoardThreadsWidth(740, 1440), 740);
      assert.equal(clampBoardThreadsWidth(1600, 1440), 1220);
      syncBoardThreadsDrawerLayout(
        dom.el("board-threads-drawer") as never,
        dom.el("board-threads-expand") as never,
        740,
        true,
      );
      assert.equal(dom.el("board-threads-drawer").classList.contains("is-expanded"), true);
      assert.equal(dom.el("board-threads-expand").getAttribute("aria-pressed"), "true");
      assert.equal(dom.el("board-threads-expand").textContent, "Restore");
      syncBoardThreadsDrawerLayout(
        dom.el("board-threads-drawer") as never,
        dom.el("board-threads-expand") as never,
        740,
        false,
      );
      assert.equal(dom.el("board-threads-drawer").classList.contains("is-expanded"), false);
      assert.equal(dom.el("board-threads-expand").getAttribute("aria-pressed"), "false");
      assert.equal(dom.el("board-threads-expand").textContent, "Expand");

      // Top nav in assets.ts keeps only Board and Ops (no view-collab or roster), with resizer, expand, and Back to board
      const shellHtml = Buffer.from(uiAssets().get("")?.body ?? "").toString("utf8");
      assert.equal(shellHtml.includes('data-view="collab"'), false);
      assert.equal(shellHtml.includes('id="view-collab"'), false);
      assert.equal(shellHtml.includes('id="roster"'), false);
      assert.equal(shellHtml.includes('id="board-threads-drawer"'), true);
      assert.equal(shellHtml.includes('id="board-threads-btn"'), true);
      assert.equal(shellHtml.includes('id="board-threads-resizer"'), true);
      assert.equal(shellHtml.includes('id="board-threads-expand"'), true);
      assert.equal(shellHtml.includes("Back to board"), true);

      // Issue #1119: narrow threads drawer status pills wrap cleanly with intrinsic width (never `flex: 1 1 0` + `nowrap`)
      // and empty `renderThread` wraps `New thread`, `h2`, and `hint` inside `.thread-head` column instead of horizontal siblings
      const appCss = Buffer.from(uiAssets().get("app.css")?.body ?? "").toString("utf8");
      assert.match(
        appCss,
        /\.btd-list-pane\s+\.tasks-status-pills\s*\{[^}]*flex-wrap:\s*wrap;/,
        "threads drawer status pills must allow wrapping at narrow widths",
      );
      assert.match(
        appCss,
        /\.btd-list-pane\s+\.tasks-st-pill\s*\{[^}]*flex:\s*0\s+0\s+auto;/,
        "threads drawer status pills must keep intrinsic label+count width without shrinking onto neighbors",
      );

      renderThread(
        { head: dom.el("thread-head") as never, body: dom.el("thread-body") as never, rail: null },
        {
          threads: new Map(),
          line: "solo-desk",
          states: new Map(),
          rules: { star: { hub: "lead" } },
          selected: null,
        } as never,
      );
      assert.equal(
        dom.el("thread-head").children.length,
        1,
        "empty thread state must mount a single .thread-head column container inside .thread-headwrap",
      );
      assert.equal(dom.el("thread-head").children[0]?.className, "thread-head");
      assert.equal(dom.el("thread-head").children[0]?.children[0]?.textContent, "New thread");
    } finally {
      dom.restore();
    }
  });

  describe("multi-seat also_to indicators in timeline and Threads (#837)", () => {
    it("labels each co-sent row with its other recipients in the timeline rail, Threads list, and thread header", () => {
      const dom = installFakeDom([
        "tl-filters",
        "tl-coverage",
        "tl-hint",
        "tl-body",
        "tasks-coverage",
        "tasks",
        "thread-head",
        "thread-body",
        "thread-jump-rail",
      ]);
      try {
        const objects = new Map<string, Record<string, unknown>>([
          ["qa", { seat: "qa", host: "claude-code", state: "idle", instance: "1.1" }],
          ["orch", { seat: "orch", host: "claude-code", state: "working", instance: "1.2" }],
          ["docs", { seat: "docs", host: "codex", state: "idle", instance: "1.3" }],
          ["ui", { seat: "ui", host: "antigravity", state: "idle", instance: "1.4" }],
        ]);
        const messages = new Map([
          [
            "m1",
            {
              id: "m1",
              ts: "2026-12-26T05:10:00Z",
              subject: "seat.qa",
              from: { kind: "person", name: "alice" },
              origin: "person",
              reply_to: null,
              refs: [],
              body: "Review release notes",
              also_to: ["orch", "docs", "ui"],
            },
          ],
          [
            "m2",
            {
              id: "m2",
              ts: "2026-12-26T05:10:00Z",
              subject: "seat.orch",
              from: { kind: "person", name: "alice" },
              origin: "person",
              reply_to: null,
              refs: [],
              body: "Review release notes",
              also_to: ["qa", "docs", "ui"],
            },
          ],
          [
            "m3",
            {
              id: "m3",
              ts: "2026-12-26T05:11:00Z",
              subject: "seat.qa",
              from: { kind: "person", name: "alice" },
              origin: "person",
              reply_to: null,
              refs: [],
              body: "Solo check",
            },
          ],
        ]);
        const threads = buildThreads(messages.values(), objects);

        renderTimelineRail({
          doc: dom.doc as never,
          filtersEl: dom.el("tl-filters") as never,
          covEl: dom.el("tl-coverage") as never,
          hintEl: dom.el("tl-hint") as never,
          bodyEl: dom.el("tl-body") as never,
          objects,
          messages,
          threads,
          localDevice: "my-mac",
          me: "alice",
          filter: "all",
          highlightedThread: null,
          selectedSeat: null,
          constellationMode: false,
          onFilterChange: () => {},
          onHighlightThread: () => {},
          onOpenThread: () => {},
          onInspectSeat: () => {},
          onCloseThread: () => {},
          onJumpLineThread: () => {},
        });

        const tlAlsoNodes = dom.findAll(dom.el("tl-body"), (n) => n.className === "tl-also");
        assert.equal(tlAlsoNodes.length, 2, "only the 2 multi-seat rows render .tl-also");
        const tlByAttr = new Map(tlAlsoNodes.map((n) => [n.getAttribute("data-also-to") ?? "", n]));
        const qaTlAlso = tlByAttr.get("orch,docs,ui");
        const orchTlAlso = tlByAttr.get("qa,docs,ui");
        assert.ok(qaTlAlso && orchTlAlso);
        assert.equal(qaTlAlso.textContent, "also to @orch, @docs +1");
        assert.equal(qaTlAlso.title, "also to @orch, @docs, @ui");
        assert.equal(orchTlAlso.textContent, "also to @qa, @docs +1");
        assert.equal(orchTlAlso.title, "also to @qa, @docs, @ui");

        const view = {
          threads,
          line: "my-fleet",
          states: objects,
          deliveries: new Map<string, string>(),
          rules: null,
          localDevice: "my-mac",
          me: "alice",
          selected: "m1",
          now: Date.parse("2026-12-26T05:15:00Z"),
          onSelect: () => {},
          onClear: () => {},
          onToggleClose: () => {},
          onFocusReply: () => {},
        };
        renderTasks(dom.el("tasks") as never, dom.el("tasks-coverage") as never, view);

        const taskAlsoNodes = dom.findAll(
          dom.el("tasks"),
          (n) => n.className === "task-also" && !n.hidden,
        );
        assert.equal(taskAlsoNodes.length, 2, "only the 2 multi-seat rows show .task-also");
        const taskByAttr = new Map(
          taskAlsoNodes.map((n) => [n.getAttribute("data-also-to") ?? "", n]),
        );
        assert.equal(taskByAttr.get("orch,docs,ui")?.textContent, "@qa · also to @orch, @docs +1");
        assert.equal(taskByAttr.get("orch,docs,ui")?.title, "@qa · also to @orch, @docs, @ui");
        assert.equal(taskByAttr.get("qa,docs,ui")?.textContent, "@orch · also to @qa, @docs +1");
        assert.equal(taskByAttr.get("qa,docs,ui")?.title, "@orch · also to @qa, @docs, @ui");

        renderThread(
          {
            head: dom.el("thread-head") as never,
            body: dom.el("thread-body") as never,
            rail: dom.el("thread-jump-rail") as never,
          },
          view,
        );
        const headAlso = dom.findAll(
          dom.el("thread-head"),
          (n) => n.getAttribute("data-thread-also-to") === "orch,docs,ui",
        )[0];
        assert.ok(headAlso, "thread header displays co-recipients note");
        assert.equal(headAlso.textContent, "also to @orch, @docs +1");
        assert.equal(headAlso.title, "also to @orch, @docs, @ui");
      } finally {
        dom.restore();
      }
    });
  });

  describe("quiet turn_ended notice under unanswered person messages (#780)", () => {
    const DRAWER_IDS = [
      "triage-dock",
      "needs-pill",
      "for-you-pill",
      "seat-drawer",
      "drawer-backdrop",
      "drawer-host-ic",
      "drawer-seat-name",
      "drawer-seat-state",
      "drawer-seat-sub",
      "drawer-actions",
      "drawer-question-sec",
      "drawer-health-sec",
      "drawer-bg-sec",
      "drawer-steps-sec",
      "drawer-steps",
      "drawer-result-sec",
      "drawer-detail",
      "drawer-ephemeral-sec",
      "drawer-queue",
      "drawer-queue-cnt",
      "drawer-tab-overview",
      "drawer-tab-transcript",
      "drawer-overview-pane",
      "drawer-transcript-pane",
      "drawer-tx-list",
      "drawer-tx-notice",
      "drawer-tx-badge",
      "drawer-tx-scope",
      "drawer-compose-input",
      "drawer-compose-send",
      "drawer-compose-attach",
      "drawer-compose-turn",
      "drawer-compose-now",
      "drawer-compose-now-note",
      "drawer-compose-perm-note",
      "drawer-compose-warn",
      "drawer-compose-hint",
      "drawer-sent-list",
      "link-confirm-sheet",
      "link-confirm-backdrop",
    ];

    it("backfills from log.query and streams from log.follow in Seat Drawer, opens transcript on click, hides on late reply_to, and ignores rejected replies", async () => {
      assert.equal(TURN_ENDED_NO_ANSWER_MESSAGE, "Its turn ended, with no answer here.");
      assert.equal(/\b(done|finished)\b/i.test(TURN_ENDED_NO_ANSWER_MESSAGE), false);

      const dom = installFakeDom(DRAWER_IDS);
      try {
        const objects = new Map<string, Record<string, unknown>>([
          [
            "dev",
            {
              seat: "dev",
              host: "claude-code",
              state: "idle",
              user: "alice",
              session_id: "s1",
              instance: "inst-1",
            },
          ],
        ]);
        const messages = new Map<string, Record<string, unknown>>([
          [
            "m-hist",
            {
              id: "m-hist",
              line: "team",
              ts: "2026-12-26T06:00:00.000Z",
              from: { kind: "person", name: "alice" },
              subject: "seat.dev",
              refs: [],
              body: "Check build flags",
            },
          ],
          [
            "m-next",
            {
              id: "m-next",
              line: "team",
              ts: "2026-12-26T06:05:00.000Z",
              from: { kind: "person", name: "alice" },
              subject: "seat.dev",
              refs: [],
              body: "Run second pass after earlier failure",
            },
          ],
        ]);
        const turnEndedMessages: TurnEndedStore = new Map();
        const rejectedMessages = new Map<
          string,
          {
            type: "rejected";
            messageId: string;
            line: string;
            seat: string | null;
            reason: string;
            ts: string;
          }
        >();
        const wsFrames: Record<string, unknown>[] = [];
        const page = {
          line: "team",
          connected: true,
          nextId: 10,
          me: "alice",
          localDevice: "desk",
          localRawStatus: {
            device_name: "desk",
            adapters: [{ host: "claude-code", transcript: true }],
          },
          capabilities: { supportsApiV1: true },
          sendingUnavailableReason: null,
          cannotAnswerByLine: new Map(),
          rejectedMessages,
          handedMessages: new Map(),
          turnEndedMessages,
          knownDeviceNames: new Map(),
          queueTickets: latestOnly(),
          queueSeat: null as string | null,
          queueLine: null as string | null,
          drawerTab: "overview" as "overview" | "transcript",
          transcriptId: null as number | null,
          transcriptSeat: null as string | null,
          transcriptEntries: [] as unknown[],
          transcriptError: null,
          messages,
          lineOrder: ["team"],
          status: { objects },
          allLines: new Map([["team", { objects, messages, threads: new Map() }]]),
        };

        const ask = async (op: string) => {
          if (op === "log.query") {
            return {
              ok: true,
              result: {
                events: [
                  {
                    ts: "2026-12-26T06:01:00.000Z",
                    type: "turn_ended",
                    line: "team",
                    seat: "dev",
                    subject: "seat.dev",
                    message_id: "m-hist",
                    instance: "inst-1",
                  },
                ],
                next: null,
              },
            };
          }
          if (op === "rules.show") return { ok: true, result: { rules: {}, cannot_answer: [] } };
          return { ok: true, result: [] };
        };

        const drawerCtrl = createSeatDrawerController({
          page: page as never,
          el: dom.el as never,
          ask: ask as never,
          sendWs: (frame: Record<string, unknown>) => {
            wsFrames.push(frame);
            return true;
          },
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          draw: () => {},
        });

        // 1. Backfill via log.query (`refreshLineSentEvents`) populates turnEndedMessages and renders quiet button.
        drawerCtrl.openSeatDrawer("dev");
        await drawerCtrl.refreshLineSentEvents("team");
        assert.notEqual(getTurnEndedForSeat(turnEndedMessages, "m-hist", "dev", "team"), null);

        const sentButtons = () =>
          dom.findAll(dom.el("drawer-sent-list"), (n) => n.className.includes("msg-turn-ended"));
        assert.equal(sentButtons().length, 1);
        const firstSentBtn = sentButtons()[0];
        assert.ok(firstSentBtn);
        assert.equal(firstSentBtn.attrs["data-turn-ended-for"], "m-hist");
        const btnText = (n: FakeEl): string =>
          `${n.textContent}${n.children.map((c) => btnText(c as FakeEl)).join("")}`;
        assert.equal(btnText(firstSentBtn), TURN_ENDED_NO_ANSWER_MESSAGE);

        // 2. Clicking the quiet line switches the drawer to the Transcript tab (`seat.transcript.follow`).
        assert.equal(page.drawerTab, "overview");
        await firstSentBtn.dispatch("click");
        assert.equal(page.drawerTab, "transcript");
        assert.equal(dom.el("drawer-tab-transcript").attrs["aria-selected"], "true");
        assert.ok(
          wsFrames.some(
            (f) =>
              f["follow"] === "seat.transcript.follow" &&
              (f["params"] as { seat?: string } | undefined)?.seat === "dev",
          ),
        );

        // 3. Live `log.follow` event for a subsequent turn (`m-next`) adds its own independent notice.
        applyLogRecord(
          {
            ts: "2026-12-26T06:06:00.000Z",
            type: "turn_ended",
            line: "team",
            seat: "dev",
            message_id: "m-next",
            instance: "inst-1",
          },
          "team",
          true,
          {
            currentLine: "team",
            queueSeat: "dev",
            addLogRow: () => {},
            queueMsgFetch: () => {},
            onTurnEnded: (ended) => {
              recordTurnEnded(turnEndedMessages, ended);
              drawerCtrl.syncComposer();
            },
            onLineChange: () => {},
            refreshQueue: () => {},
          },
        );
        assert.equal(sentButtons().length, 2);

        // 4. A rejected reply (`reply_to: "m-hist"`) did not arrive, so `m-hist` keeps its notice.
        messages.set("r-rejected", {
          id: "r-rejected",
          line: "team",
          ts: "2026-12-26T06:06:30.000Z",
          from: { kind: "seat", name: "dev" },
          subject: "person.alice",
          reply_to: "m-hist",
          refs: [],
          body: "Refused reply",
        });
        rejectedMessages.set("r-rejected", {
          type: "rejected",
          messageId: "r-rejected",
          line: "team",
          seat: "dev",
          reason: "not_allowed",
          ts: "2026-12-26T06:06:31.000Z",
        });
        drawerCtrl.syncComposer();
        assert.equal(
          sentButtons().some((b) => b.attrs["data-turn-ended-for"] === "m-hist"),
          true,
          "rejected reply must not hide turn_ended",
        );

        // 5. Late arrived reply (`reply_to: "m-hist"`, even to another seat subject) hides `m-hist` while `m-next` stays.
        messages.set("r-late", {
          id: "r-late",
          line: "team",
          ts: "2026-12-26T06:07:00.000Z",
          from: { kind: "seat", name: "dev" },
          subject: "seat.orch",
          reply_to: "m-hist",
          refs: [],
          body: "Forwarded build summary",
        });
        drawerCtrl.syncComposer();
        assert.deepEqual(
          sentButtons().map((b) => b.attrs["data-turn-ended-for"]),
          ["m-next"],
        );

        // 6. Never counts toward Needs you or triggers live desktop nudges.
        const threads = buildThreads(messages.values() as never, objects);
        const attn = attentionItems(objects, threads, "desk", new Map(), []);
        assert.deepEqual(attn, []);
        const nudges = evaluateLiveNudges({
          seeded: true,
          backfillDone: true,
          inFlightCount: 0,
          queueLength: 0,
          seenKeys: new Set(),
          lineActivatedAt: 0,
          alerts: attn,
          doneThreads: [],
        });
        assert.deepEqual(nudges.freshAlerts, []);
        assert.deepEqual(nudges.freshDone, []);
        assert.deepEqual(nudges.freshCompletions, []);
      } finally {
        dom.restore();
      }
    });

    it("updates Threads message bubbles in place, respects multi-seat also_to per seat, and suppresses remote/foreign/no-transcript seats", async () => {
      const dom = installFakeDom(["thread-head", "thread-body", "thread-jump-rail"]);
      try {
        const states = new Map<string, Record<string, unknown>>([
          [
            "dev",
            { seat: "dev", host: "claude-code", user: "alice", state: "idle", instance: "1" },
          ],
          ["ui", { seat: "ui", host: "codex", user: "alice", state: "idle", instance: "2" }],
          [
            "remote-worker",
            {
              seat: "remote-worker",
              host: "claude-code",
              user: "alice",
              device_name: "linux-box",
              state: "idle",
              instance: "3",
            },
          ],
          [
            "remote-no-device",
            {
              seat: "remote-no-device",
              host: "claude-code",
              user: "alice",
              state: "unknown",
              remote_reason: "hub_offline",
              instance: null,
            },
          ],
          [
            "headless",
            { seat: "headless", host: "acp-headless", user: "alice", state: "idle", instance: "4" },
          ],
          [
            "foreign",
            { seat: "foreign", host: "claude-code", user: "bob", state: "idle", instance: "5" },
          ],
        ]);
        const adapters = [
          { host: "claude-code", transcript: true },
          { host: "codex", transcript: true },
          { host: "acp-headless", transcript: false },
        ];
        assert.equal(
          canShowSeatConversation(states.get("dev"), {
            localDevice: "my-mac",
            me: "alice",
            adapters,
          }),
          true,
        );
        assert.equal(
          canShowSeatConversation(states.get("remote-worker"), {
            localDevice: "my-mac",
            me: "alice",
            adapters,
          }),
          false,
        );
        assert.equal(
          canShowSeatConversation(states.get("remote-no-device"), {
            localDevice: "my-mac",
            me: "alice",
            adapters,
          }),
          false,
          "a remote seat carrying remote_reason without device_name must not show a local conversation link",
        );
        assert.equal(
          canShowSeatConversation(states.get("headless"), {
            localDevice: "my-mac",
            me: "alice",
            adapters,
          }),
          false,
        );
        assert.equal(
          canShowSeatConversation(states.get("foreign"), {
            localDevice: "my-mac",
            me: "alice",
            adapters,
          }),
          false,
        );

        const allMessages = new Map<string, Record<string, unknown>>([
          [
            "m1",
            {
              id: "m1",
              line: "my-fleet",
              ts: "2026-12-26T06:10:00.000Z",
              from: { kind: "person", name: "alice" },
              subject: "seat.dev",
              also_to: ["ui", "remote-worker", "remote-no-device", "headless"],
              refs: [],
              body: "Verify release bundle",
            },
          ],
          [
            "m2",
            {
              id: "m2",
              line: "my-fleet",
              ts: "2026-12-26T06:10:30.000Z",
              from: { kind: "person", name: "alice" },
              subject: "seat.dev",
              reply_to: "m1",
              refs: [],
              body: "Follow-up note without turn_ended",
            },
          ],
        ]);
        let allMessagesScans = 0;
        const trackedAllMessages = {
          get size() {
            return allMessages.size;
          },
          get: (k: string) => allMessages.get(k),
          has: (k: string) => allMessages.has(k),
          values: () => {
            allMessagesScans += 1;
            return allMessages.values();
          },
        };
        const turnEndedMessages: TurnEndedStore = new Map();
        const openedTranscripts: string[] = [];

        const renderNow = () => {
          const threads = buildThreads(allMessages.values() as never, states);
          renderThread(
            {
              head: dom.el("thread-head") as never,
              body: dom.el("thread-body") as never,
              rail: dom.el("thread-jump-rail") as never,
            },
            {
              threads,
              line: "my-fleet",
              states,
              adapters,
              deliveries: new Map(),
              turnEndedMessages,
              allMessages: trackedAllMessages as never,
              rules: null,
              localDevice: "my-mac",
              me: "alice",
              selected: "m1",
              now: Date.parse("2026-12-26T06:15:00.000Z"),
              onSelect: () => {},
              onClear: () => {},
              onToggleClose: () => {},
              onFocusReply: () => {},
              onOpenTranscript: (seat: string) => openedTranscripts.push(seat),
            },
          );
        };

        // Initial render before turn_ended (even when another message ID has turn_ended): zero scans of allMessages!
        recordTurnEnded(turnEndedMessages, {
          messageId: "m-other-thread",
          line: "my-fleet",
          seat: "dev",
          instance: "i0",
          ts: "2026-12-26T06:00:00.000Z",
        });
        renderNow();
        assert.equal(
          allMessagesScans,
          0,
          "messages without a turn_ended record must not copy or scan allMessages",
        );
        const threadBtns = () =>
          dom.findAll(
            dom.el("thread-body"),
            (n) => n.className.includes("msg-turn-ended") && n.tag === "button",
          );
        assert.equal(threadBtns().length, 0);

        // Record turn_ended for all 5 recipients: only local transcript-capable own seats (`dev`, `ui`) appear in place!
        for (const s of ["dev", "ui", "remote-worker", "remote-no-device", "headless"]) {
          const rec = extractTurnEndedLogRecord({
            type: "turn_ended",
            line: "my-fleet",
            seat: s,
            message_id: "m1",
            instance: "i1",
            ts: "2026-12-26T06:11:00.000Z",
          });
          assert.ok(rec);
          recordTurnEnded(turnEndedMessages, rec);
        }
        renderNow();
        assert.equal(
          allMessagesScans,
          1,
          "only m1 (with an eligible local turn_ended) copies allMessages; m2 does not",
        );
        assert.deepEqual(
          threadBtns().map((b) => b.attrs["data-turn-ended-seat"]),
          ["dev", "ui"],
        );
        const textOf = (n: FakeEl): string =>
          `${n.textContent}${n.children.map((c) => textOf(c as FakeEl)).join("")}`;
        const firstThreadBtn = threadBtns()[0];
        assert.ok(firstThreadBtn);
        assert.equal(textOf(firstThreadBtn), `@dev: ${TURN_ENDED_NO_ANSWER_MESSAGE}`);
        await firstThreadBtn.dispatch("click");
        assert.deepEqual(openedTranscripts, ["dev"]);

        // Late reply from `ui` (`reply_to: "m1"`) hides `@ui`'s line in place while keeping `@dev`'s!
        allMessages.set("r-ui", {
          id: "r-ui",
          line: "my-fleet",
          ts: "2026-12-26T06:12:00.000Z",
          from: { kind: "seat", name: "ui" },
          subject: "person.alice",
          reply_to: "m1",
          refs: [],
          body: "UI checks green.",
        });
        assert.equal(
          hasArrivedReplyToMessage("m1", allMessages.values(), {
            seat: "ui",
            isMultiRecipient: true,
          }),
          true,
        );
        assert.equal(
          hasArrivedReplyToMessage("m1", allMessages.values(), {
            seat: "dev",
            isMultiRecipient: true,
          }),
          false,
        );
        renderNow();
        assert.deepEqual(
          threadBtns().map((b) => b.attrs["data-turn-ended-seat"]),
          ["dev"],
        );
      } finally {
        dom.restore();
      }
    });

    it("surfaces turn_ended on answered For-you reply cards, opens Transcript tab on click, and clears on late reply_to", async () => {
      const dom = installFakeDom(DRAWER_IDS);
      try {
        const objects = new Map<string, Record<string, unknown>>([
          [
            "dev",
            { seat: "dev", host: "claude-code", state: "idle", user: "alice", instance: "1" },
          ],
        ]);
        const turnEndedMessages: TurnEndedStore = new Map();
        const messages = new Map<string, Record<string, unknown>>();
        const page = {
          line: "team",
          connected: true,
          nextId: 1,
          me: "alice",
          localDevice: "desk",
          localRawStatus: {
            device_name: "desk",
            adapters: [{ host: "claude-code", transcript: true }],
          },
          capabilities: { supportsApiV1: true },
          sendingUnavailableReason: null,
          cannotAnswerByLine: new Map(),
          rejectedMessages: new Map(),
          handedMessages: new Map(),
          turnEndedMessages,
          knownDeviceNames: new Map(),
          queueTickets: latestOnly(),
          queueSeat: null as string | null,
          queueLine: null as string | null,
          drawerTab: "overview" as "overview" | "transcript",
          transcriptId: null as number | null,
          transcriptSeat: null as string | null,
          transcriptEntries: [] as unknown[],
          transcriptError: null,
          messages,
          lineOrder: ["team"],
          status: { objects },
          allLines: new Map([["team", { objects, messages, threads: new Map() }]]),
          forYouSupported: true,
          forYouCounts: { unread: 0, questions: 1 },
        };
        const inboxRows: Record<string, unknown>[] = [
          {
            message: {
              id: "01JFQ1",
              line: "team",
              ts: "2026-12-26T06:20:00.000Z",
              from: { kind: "seat", name: "dev" },
              subject: "person.alice",
              mark: "question",
              body: "Deploy to staging?",
            },
            read: true,
            answered: false,
            dismissed: false,
          },
        ];
        const ask = async (op: string) => {
          if (op === "person.inbox")
            return { ok: true, result: { messages: inboxRows, next: null } };
          if (op === "msg.publish") {
            if (inboxRows[0] !== undefined) inboxRows[0]["answered"] = true;
            return {
              ok: true,
              result: { id: "01JFREPLY1", deliveries: [{ seat: "dev", mode: "turn" }] },
            };
          }
          if (op === "rules.show") return { ok: true, result: { rules: {}, cannot_answer: [] } };
          return { ok: true, result: [] };
        };
        const drawerCtrl = createSeatDrawerController({
          page: page as never,
          el: dom.el as never,
          ask: ask as never,
          sendWs: () => true,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          draw: () => {},
        });
        const forYouCtrl = createForYouController({
          doc: dom.doc as never,
          page: page as never,
          ask: ask as never,
          drawerCtrl,
          draw: () => {},
        });
        const words = (n: FakeEl): string =>
          `${n.textContent}${n.children.map((c) => words(c as FakeEl)).join("")}`;

        await forYouCtrl.refreshInbox({ initial: true });
        const replyBtn = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.tag === "button" && words(n) === "Reply",
        )[0];
        assert.ok(replyBtn);
        await replyBtn.dispatch("click");
        const ta = dom.findAll(forYouCtrl.element as never, (n) => n.tag === "textarea")[0];
        assert.ok(ta);
        ta.value = "Yes, go ahead.";
        await ta.dispatch("input");
        const form = dom.findAll(forYouCtrl.element as never, (n) => n.tag === "form")[0];
        assert.ok(form);
        await form.dispatch("submit");
        await new Promise((r) => setTimeout(r, 0));
        await forYouCtrl.refreshInbox();

        // Even though `question.answered === true` (person answered `01JFQ1`), `turn_ended` for `01JFREPLY1` shows!
        recordTurnEnded(turnEndedMessages, {
          messageId: "01JFREPLY1",
          line: "team",
          seat: "dev",
          instance: "1",
          ts: "2026-12-26T06:21:00.000Z",
        });
        forYouCtrl.render();
        const fyTurnBtns = () =>
          dom.findAll(forYouCtrl.element as never, (n) => n.className.includes("fy-turn-ended"));
        assert.equal(fyTurnBtns().length, 1);
        const firstFyBtn = fyTurnBtns()[0];
        assert.ok(firstFyBtn);
        assert.equal(words(firstFyBtn), TURN_ENDED_NO_ANSWER_MESSAGE);

        await firstFyBtn.dispatch("click");
        assert.equal(page.queueSeat, "dev");
        assert.equal(page.queueLine, "team");
        assert.equal(page.drawerTab, "transcript");

        // Late follow-up message in `person.inbox` with `reply_to: "01JFREPLY1"` hides the quiet line immediately.
        inboxRows.push({
          message: {
            id: "01JFDONE1",
            line: "team",
            ts: "2026-12-26T06:22:00.000Z",
            from: { kind: "seat", name: "dev" },
            subject: "person.alice",
            mark: "done",
            reply_to: "01JFREPLY1",
            body: "Staging deployed.",
          },
          read: false,
          answered: false,
          dismissed: false,
        });
        await forYouCtrl.refreshInbox();
        assert.equal(fyTurnBtns().length, 0);
      } finally {
        dom.restore();
      }
    });
  });

  describe("collaborator seats stay out of Needs you and decision sheet stays honest", () => {
    it("deduplicates identical title/detail and names own remote computer on decision sheet", () => {
      const dom = installFakeDom(["proposal-sheet", "proposal-backdrop"]);
      try {
        const objects = new Map<string, Record<string, unknown>>([
          [
            "office-dev",
            {
              seat: "office-dev",
              state: "blocked",
              waiting_for: "input needed",
              device_name: "office-mac",
              remote_reason: null,
              instance: "1.1",
            },
          ],
          [
            "local-dev",
            {
              seat: "local-dev",
              state: "blocked",
              waiting_for: "Approve Bash",
              device_name: "my-mac",
              instance: "1.2",
            },
          ],
          [
            "mick-desk",
            {
              seat: "mick-desk",
              state: "blocked",
              waiting_for: "input needed",
              device_name: null,
              remote_reason: null,
              instance: "1.3",
            },
          ],
        ]);
        const page: Record<string, unknown> = {
          line: "saveslot-apps",
          me: "zoe",
          localDevice: "my-mac",
          status: { objects },
          allLines: new Map(),
          localRawStatus: { adapters: [] },
          activeProposal: null,
          activeJoin: null,
          activeDecision: null,
        };
        const ctrl = createInboxSheetController({
          page,
          el: dom.el as never,
          ask: (async () => ({ ok: true as const, result: {} })) as never,
          isOverlaySurface: false,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          draw: () => {},
          renderOverlay: () => {},
          refreshInbox: async () => {},
          recordHistory: () => {},
          showReceipt: () => {},
          enterSeatAction: async () => {},
          openSeatDrawer: () => {},
          snoozeBlocker: () => {},
        });

        // 1. Own remote computer seat with duplicate title === detail
        ctrl.openDecisionSheet({
          key: "k1",
          line: "saveslot-apps",
          seat: "office-dev",
          priority: "P1",
          title: "input needed",
          detail: "input needed",
          question: {
            kind: "permission",
            text: "input needed",
            optionItems: [],
            hostOnly: true,
          } as never,
        });
        const sheet = dom.el("proposal-sheet");
        assert.equal(
          dom.findAll(sheet, (n) => n.className === "prop-lines").length,
          0,
          "duplicate detail matching title must not render a second text box",
        );
        const remoteHint = dom.findAll(sheet, (n) => n.className === "hint")[0]?.textContent ?? "";
        assert.equal(
          remoteHint,
          'Answer this prompt in the host session window on your computer "office-mac".',
        );

        // 2. Local host-only prompt keeps local window instruction
        ctrl.openDecisionSheet({
          key: "k2",
          line: "saveslot-apps",
          seat: "local-dev",
          priority: "P1",
          title: "Approve Bash",
          detail: "Run npm test",
          question: {
            kind: "permission",
            text: "Run npm test",
            optionItems: [],
            hostOnly: true,
          } as never,
        });
        assert.equal(dom.findAll(sheet, (n) => n.className === "prop-lines").length, 1);
        assert.equal(
          dom.findAll(sheet, (n) => n.className === "hint")[0]?.textContent,
          "Answer this prompt directly in the host session window.",
        );

        // 3. Collaborator seat never offers Open terminal and gives honest foreign hint
        ctrl.openDecisionSheet({
          key: "k3",
          line: "saveslot-apps",
          seat: "mick-desk",
          priority: "P1",
          title: "input needed",
          detail: "input needed",
          question: {
            kind: "permission",
            text: "input needed",
            optionItems: [],
            hostOnly: true,
          } as never,
        });
        assert.equal(
          dom
            .findAll(sheet, (n) => n.tag === "button")
            .some((b) => b.textContent.includes("Open terminal")),
          false,
        );
        assert.match(
          dom.findAll(sheet, (n) => n.className === "hint")[0]?.textContent ?? "",
          /belongs to another user/,
        );
      } finally {
        dom.restore();
      }
    });

    it("excludes collaborator seats from triage dock, constellation alerts, and seat composer", async () => {
      const { renderTriageDock } = await import("../src/ui/page/triage-dock.js");
      const dom = installFakeDom([
        "triage-dock",
        "needs-pill",
        "cosmos-viewport",
        "cosmos-stage",
        "cosmos-tooltip",
        "seat-drawer",
        "drawer-host-ic",
        "drawer-seat-name",
        "drawer-seat-state",
        "drawer-seat-sub",
        "drawer-actions",
        "drawer-detail",
        "drawer-queue-sec",
        "drawer-queue",
        "drawer-queue-cnt",
        "drawer-health-sec",
        "drawer-health",
        "drawer-describe-sec",
        "drawer-sandbox-sec",
        "drawer-reply-blocked-sec",
        "drawer-bg-sec",
        "drawer-steps-sec",
        "drawer-compose-input",
        "drawer-compose-send",
        "drawer-compose-attach",
        "drawer-compose-now",
        "drawer-compose-turn",
        "drawer-compose-warn",
        "drawer-compose-perm-note",
        "drawer-compose-now-note",
        "drawer-sent-list",
        "drawer-compose-hint",
        "drawer-tx-badge",
        "drawer-tx-scope",
        "drawer-tx-notice",
        "drawer-tx-list",
        "drawer-tab-overview",
        "drawer-tab-transcript",
        "drawer-pane-overview",
        "drawer-pane-transcript",
      ]);
      try {
        const objects = new Map<string, Record<string, unknown>>([
          [
            "mick-desk",
            {
              seat: "mick-desk",
              state: "blocked",
              waiting_for: "input needed",
              host: null,
              device_name: null,
              remote_reason: null,
              instance: "1.1",
            },
          ],
          [
            "sam-core",
            {
              seat: "sam-core",
              user: "lan:sam",
              state: "blocked",
              waiting_for: "Approve Bash",
              device_name: "sam-mbp",
              remote_reason: null,
              instance: "1.2",
            },
          ],
        ]);
        const res = renderTriageDock({
          doc: (globalThis as Record<string, unknown>)["document"] as never,
          dockEl: dom.el("triage-dock") as never,
          needsPill: dom.el("needs-pill") as never,
          objects,
          threads: new Map(),
          localDevice: "my-mac",
          me: "lan:zoe",
          archivedAlerts: new Set(),
          otherLineBlockers: [],
          triageOpen: true,
          suppressDock: false,
          activeIndex: 0,
          now: Date.parse("2026-12-29T07:30:00Z"),
          onToggleOpen: () => {},
          onClear: () => {},
          onOpenThread: () => {},
          onInspectSeat: () => {},
          onJumpOtherLine: () => {},
        });
        assert.equal(res.count, 0);
        assert.equal(res.totalAllLines, 0);
        assert.equal(dom.el("needs-pill").hidden, true);

        // Constellation island ignores collaborator blocked seats for alert orbit/badge
        renderConstellationCosmos({
          doc: (globalThis as Record<string, unknown>)["document"] as never,
          viewportEl: dom.el("cosmos-viewport") as never,
          stageEl: dom.el("cosmos-stage") as never,
          tooltipEl: dom.el("cosmos-tooltip") as never,
          currentLine: "saveslot-apps",
          me: "lan:zoe",
          islands: [
            {
              line: "saveslot-apps",
              mode: "mesh",
              team: true,
              hubName: null,
              seats: [...objects.values()],
              blockedCount: 0,
              workingCount: 0,
              waitCount: 0,
              doneTasks: 0,
              totalTasks: 0,
            },
          ],
          resources: { devices: [], quotas: [] },
          offsets: new Map(),
          focusKey: null,
          onFocusChange: () => {},
          onSelectLine: () => {},
          onQuickDispatchLine: () => {},
        });
        assert.equal(
          dom.findAll(dom.el("cosmos-stage"), (n) => n.className.includes("cosmos-alert-badge"))
            .length,
          0,
          "collaborator blocked seats must not add an alert badge on the constellation island",
        );

        // Opening 0.6.x blocked collaborator seat drawer disables composer cleanly
        const page: Record<string, unknown> = {
          line: "saveslot-apps",
          me: "lan:zoe",
          localDevice: "my-mac",
          status: { objects },
          allLines: new Map(),
          threads: new Map(),
          messages: new Map(),
          handedMessages: new Map(),
          rejectedMessages: new Map(),
          knownDeviceNames: new Map(),
          cannotAnswerByLine: new Map(),
          capabilities: { supportsApiV1: true, supportsTranscript: true },
          localRawStatus: { adapters: [] },
          queueSeat: null,
          queueLine: null,
          drawerTab: "overview",
          transcriptEntries: [],
          queueTickets: { begin: () => 1, current: () => true },
        };
        const drawerCtrl = createSeatDrawerController({
          page: page as never,
          el: dom.el as never,
          ask: (async () => ({ ok: true as const, result: [] })) as never,
          sendWs: () => true,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          draw: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
        });
        drawerCtrl.openSeatDrawer("mick-desk");
        await flush();
        assert.equal(
          (dom.el("drawer-compose-input") as unknown as { disabled: boolean }).disabled,
          true,
        );
        assert.match(dom.el("drawer-compose-hint").textContent, /another user's seat/);
        assert.equal(dom.findAll(dom.el("drawer-actions"), (n) => n.tag === "button").length, 0);
        drawerCtrl.closeDrawer();
      } finally {
        dom.restore();
      }
    });
  });

  describe("triage dock one-click filter tabs (All / For you / Attention / Account)", () => {
    it("switches panes cleanly without detaching forYouElement and updates tab aria-selected", async () => {
      const dom = installFakeDom(["triage-dock", "needs-pill", "for-you-pill"]);
      try {
        const dockEl = dom.el("triage-dock");
        const needsPill = dom.el("needs-pill");
        const forYouPill = dom.el("for-you-pill");
        const fyEl = dom.doc.createElement("section");
        fyEl.id = "for-you-sec";

        const objects = new Map<string, Record<string, unknown>>([
          [
            "worker",
            {
              seat: "worker",
              user: "lan:alice",
              instance: "1.1",
              state: "failed",
              device_name: "mac-a",
              host: "codex",
            },
          ],
        ]);
        const inbox = {
          rev: 1,
          proposals: [
            {
              proposal_id: "prop-1",
              kind: "line.rules",
              title: "Update line rules",
              may_confirm: true,
              created: new Date().toISOString(),
              created_ms: Date.now(),
              expires_at: new Date(Date.now() + 60_000).toISOString(),
              expires_at_ms: Date.now() + 60_000,
            },
            {
              proposal_id: "prop-2",
              kind: "device.approve",
              title: "Approve studio-mac",
              may_confirm: false,
              created: new Date().toISOString(),
              created_ms: Date.now(),
              expires_at: new Date(Date.now() + 60_000).toISOString(),
              expires_at_ms: Date.now() + 60_000,
            },
          ],
          joins: [],
        };

        let activeTab: "all" | "for_you" | "attention" | "account" = "all";
        const render = () =>
          renderTriageDock({
            doc: dom.doc as never,
            dockEl: dockEl as never,
            needsPill: needsPill as never,
            forYouPill: forYouPill as never,
            objects,
            threads: new Map(),
            localDevice: "mac-a",
            me: "lan:alice",
            localAccounts: [],
            adapters: [],
            archivedAlerts: new Set(),
            otherLineBlockers: [],
            inbox,
            forYouSupported: true,
            forYouCounts: { unread: 2, questions: 1 },
            notDeliveredCount: 0,
            forYouElement: fyEl as never,
            focusForYou: activeTab === "for_you",
            activeTab,
            onSelectTab: (tab) => {
              activeTab = tab;
              dockEl.removeAttribute("data-sig");
              render();
            },
            triageOpen: true,
            suppressDock: false,
            activeIndex: 0,
            now: Date.now(),
            onToggleOpen: () => {},
            onClear: () => {},
            onOpenThread: () => {},
            onInspectSeat: () => {},
            onJumpOtherLine: () => {},
          });

        render();
        const tabIds = () =>
          dom
            .findAll(
              dockEl,
              (n) =>
                n.className.includes("tr-tab") &&
                !n.className.includes("tr-tabs") &&
                !n.className.includes("tr-tab-cnt"),
            )
            .map((n) => ({
              id: n.dataset["triageTab"],
              selected: n.attrs["aria-selected"],
            }));
        assert.deepEqual(tabIds(), [
          { id: "all", selected: "true" },
          { id: "for_you", selected: "false" },
          { id: "attention", selected: "false" },
          { id: "account", selected: "false" },
        ]);

        const attnPane = () => dom.findAll(dockEl, (n) => n.className.includes("tr-pane-attn"))[0];
        const govPane = () => dom.findAll(dockEl, (n) => n.className.includes("tr-pane-gov"))[0];
        assert.equal(fyEl.hidden, false);
        assert.equal(attnPane()?.hidden, false);
        assert.equal(govPane()?.hidden, false);

        // Switch to For you tab: only For you stays visible, same DOM element preserved
        const fyTabBtn = dom.findAll(dockEl, (n) => n.dataset["triageTab"] === "for_you")[0];
        assert.ok(fyTabBtn !== undefined);
        await fyTabBtn.dispatch("click");
        assert.equal(activeTab, "for_you");
        assert.equal(fyEl.hidden, false);
        assert.equal(attnPane()?.hidden, true);
        assert.equal(govPane()?.hidden, true);
        assert.equal(dom.findAll(dockEl, (n) => n.id === "for-you-sec")[0], fyEl);

        // Switch to Account tab: only Account governance pane stays visible, and may_confirm:false reads "Withdraw only"
        const acctTabBtn = dom.findAll(dockEl, (n) => n.dataset["triageTab"] === "account")[0];
        assert.ok(acctTabBtn !== undefined);
        await acctTabBtn.dispatch("click");
        assert.equal(activeTab, "account");
        assert.equal(fyEl.hidden, true);
        assert.equal(attnPane()?.hidden, true);
        assert.equal(govPane()?.hidden, false);
        const withdrawCard = dom.findAll(
          dockEl,
          (n) => n.dataset["triageProposal"] === "prop-2",
        )[0];
        assert.ok(withdrawCard !== undefined);
        const withdrawSub = dom.findAll(withdrawCard, (n) => n.className === "tr-gov-sub")[0];
        assert.ok(withdrawSub !== undefined);
        assert.match(withdrawSub.textContent, /^Withdraw only\b/);
        assert.equal(withdrawSub.textContent.includes("Waiting on another device"), false);

        // Switch to Attention tab: only Attention pane stays visible
        const attnTabBtn = dom.findAll(dockEl, (n) => n.dataset["triageTab"] === "attention")[0];
        assert.ok(attnTabBtn !== undefined);
        await attnTabBtn.dispatch("click");
        assert.equal(activeTab, "attention");
        assert.equal(fyEl.hidden, true);
        assert.equal(attnPane()?.hidden, false);
        assert.equal(govPane()?.hidden, true);
      } finally {
        dom.restore();
      }
    });
  });
});
