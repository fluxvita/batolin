import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { took as cliStatsTook } from "../src/cli/commands/stats.ts";
import { statsWords } from "../src/cli/words/stats.ts";
import { unknownUser } from "../src/cloud/parties.ts";
import { type Stats, statsOf } from "../src/local/stats.ts";
import { createOpsViewController } from "../src/ui/page/ops-view.js";
import {
  aggregateBucketsByLocalDay,
  computeSeatBusyShare,
  createDrawerStatsBlock,
  createOpsStatsController,
  formatDrawerSeatStatsSummary,
  formatNotDeliveredSummary,
  formatSeatUntimedNote,
  formatStatsLocalMoment,
  formatStatsParty,
  formatStatsTook,
  isStatsLogClamped,
  isUnknownStatsBucket,
  normalizeLogStats,
  renderOpsStatsView,
  STATS_LIVE_PAUSE_MS,
  STATS_MAX_AGE_MS,
  STATS_UNSUPPORTED_NOTE,
  statsStepMsForWindow,
} from "../src/ui/page/stats-view.js";
import { installFakeDom } from "./ui-page-harness.ts";
import { world } from "./world.ts";

describe("0034 controllers: rules check/write guards & log.stats v2 dashboard", () => {
  it("uses #439/#441 rules.check widening hash, fails closed on legacy server, and handles widens_unseen (Mutation 6, #2)", async () => {
    const dom = installFakeDom([
      "rules",
      "rules-verdict",
      "rules-edit-btn",
      "rules-save-btn",
      "rules-cancel-btn",
    ]);
    try {
      const checks: Record<string, unknown>[] = [];
      const writes: Record<string, unknown>[] = [];
      const receipts: string[] = [];
      let checkMode: "legacy" | "widen" | "draft" | "invalid" | "file_changed" = "legacy";
      let returnUnseenOnce = false;
      const page = {
        line: "team-line",
        rules: { version: 3, star: { hub: "lead" }, grants: [] },
        rulesRev: 1,
        rulesEditing: false,
        rulesEditText: "",
        rulesSourceHeading: "",
        rulesRawJson: "",
        rawAccountsList: [],
        localAccounts: [],
        localRawStatus: null,
        doctorWarnings: [],
      };
      const ctrl = createOpsViewController({
        page,
        el: dom.el as never,
        ask: (async (op: string, params?: Record<string, unknown>) => {
          if (op === "rules.read") {
            return {
              ok: true as const,
              result: {
                path: "lines/team-line/rules.json",
                text: JSON.stringify(page.rules),
                hash: "a".repeat(64),
              },
            };
          }
          if (op === "rules.check") {
            checks.push(params ?? {});
            if (checkMode === "legacy")
              return { ok: true as const, result: { ok: true, problems: [] } };
            if (checkMode === "file_changed") {
              return { ok: false as const, error: { code: "file_changed", message: "changed" } };
            }
            if (checkMode === "invalid") {
              return {
                ok: true as const,
                result: {
                  ok: false,
                  problems: [{ severity: "error", message: "bad rules" }],
                  widens: null,
                  lines: null,
                  takes_effect: null,
                  widens_sha256: null,
                },
              };
            }
            if (checkMode === "draft") {
              return {
                ok: true as const,
                result: {
                  ok: true,
                  problems: [],
                  widens: ["grants: a grant added"],
                  lines: [],
                  takes_effect: false,
                  widens_sha256: "DRAFT_HASH",
                },
              };
            }
            return {
              ok: true as const,
              result: {
                ok: true,
                problems: [],
                widens: ["star: star changed", "grants: a grant added"],
                lines: ["limits: lowered"],
                takes_effect: true,
                widens_sha256: "WIDENS_HASH_1",
              },
            };
          }
          if (op === "rules.write") {
            writes.push(params ?? {});
            if (returnUnseenOnce) {
              returnUnseenOnce = false;
              return {
                ok: false as const,
                error: {
                  code: "widens_unseen",
                  message: "re-check required",
                  widens: ["star: star changed"],
                  widens_sha256: "WIDENS_HASH_2",
                },
              };
            }
            return { ok: true as const, result: { hash: "b".repeat(64) } };
          }
          if (op === "rules.show") {
            return {
              ok: true as const,
              result: { line: "team-line", source: "rules.json", rules: page.rules, defaulted: [] },
            };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        showError: () => {},
        showReceipt: (msg: string) => receipts.push(msg),
        draw: () => {},
      });

      await ctrl.startRulesEdit();
      const ed = dom.doc.getElementById("rules-editor-input");
      assert.ok(ed !== null);
      ed.value = JSON.stringify({
        version: 3,
        star: { hub: "other-hub" },
        grants: [{ user: "lan:sam", publish: { allow: ["seat.*"] } }],
      });

      // Legacy pre-#441 response fails closed (never calls rules.write)
      await ctrl.saveEditedRules();
      assert.equal(writes.length, 0);
      assert.deepEqual(checks[0], {
        line: "team-line",
        text: ed.value,
        base_hash: "a".repeat(64),
      });
      assert.equal(dom.el("rules-verdict").className, "rules-verdict is-bad");

      // file_changed and invalid both block rules.write
      checkMode = "file_changed";
      await ctrl.saveEditedRules();
      assert.equal(writes.length, 0);
      checkMode = "invalid";
      await ctrl.saveEditedRules();
      assert.equal(writes.length, 0);

      // Widening local rules: first save warns and does NOT write
      checkMode = "widen";
      await ctrl.saveEditedRules();
      assert.equal(writes.length, 0);
      assert.equal(dom.findAll(dom.el("rules"), (n) => n.className === "prop-widens").length, 1);
      assert.equal(dom.el("rules-verdict").className, "rules-verdict is-bad");

      // Second save sends widens_sha256; if server answers widens_unseen, caches new hash and warns
      returnUnseenOnce = true;
      await ctrl.saveEditedRules();
      assert.equal(writes.length, 1);
      assert.equal(writes[0]?.["widens_sha256"], "WIDENS_HASH_1");
      assert.ok(receipts.some((r) => r.includes("widens_unseen")));

      // Editing text clears pending widening confirmation
      const edAfterUnseen = dom.doc.getElementById("rules-editor-input");
      assert.ok(edAfterUnseen !== null);
      edAfterUnseen.value = `${edAfterUnseen.value} `;
      await edAfterUnseen.dispatch("input");
      await ctrl.saveEditedRules();
      assert.equal(writes.length, 1);

      // Re-saving unchanged text sends the hash from rules.check and succeeds
      await ctrl.saveEditedRules();
      assert.equal(writes.length, 2);
      assert.equal(writes[1]?.["base_hash"], "a".repeat(64));
      assert.equal(writes[1]?.["widens_sha256"], "WIDENS_HASH_1");

      // Networked draft (takes_effect: false) saves directly without widens_sha256
      checkMode = "draft";
      writes.length = 0;
      await ctrl.startRulesEdit();
      const edDraft = dom.doc.getElementById("rules-editor-input");
      assert.ok(edDraft !== null);
      edDraft.value = JSON.stringify({ version: 3, grants: [{ user: "lan:sam" }] });
      await ctrl.saveEditedRules();
      assert.equal(writes.length, 1);
      assert.equal("widens_sha256" in (writes[0] ?? {}), false);
    } finally {
      dom.restore();
    }
  });

  it("latches editingLine across rules.read, rules.check, and rules.write when switching lines", async () => {
    const dom = installFakeDom([
      "rules",
      "rules-verdict",
      "rules-edit-btn",
      "rules-save-btn",
      "rules-cancel-btn",
    ]);
    try {
      const sameDefaultHash = "d".repeat(64);
      const calls: { op: string; argLine: string | null | undefined; paramLine: unknown }[] = [];
      const receipts: string[] = [];
      let releaseCheck!: () => void;
      const checkGate = new Promise<void>((r) => {
        releaseCheck = r;
      });
      const page = {
        line: "line-a",
        rules: { version: 3, grants: [] },
        rulesRev: 1,
        rulesEditing: false,
        rulesEditText: "",
        rulesSourceHeading: "",
        rulesRawJson: '{"version":3}',
        rawAccountsList: [],
        localAccounts: [],
        localRawStatus: null,
        doctorWarnings: [],
      };
      const ctrl = createOpsViewController({
        page,
        el: dom.el as never,
        ask: (async (op: string, params?: Record<string, unknown>, line?: string | null) => {
          calls.push({ op, argLine: line, paramLine: params?.["line"] });
          if (op === "rules.read") {
            return {
              ok: true as const,
              result: {
                path: "lines/line-a/rules.json",
                text: '{"version":3}',
                hash: sameDefaultHash,
              },
            };
          }
          if (op === "rules.check") {
            await checkGate;
            return {
              ok: true as const,
              result: {
                ok: true,
                problems: [],
                widens: [],
                lines: [],
                takes_effect: true,
                widens_sha256: null,
              },
            };
          }
          if (op === "rules.write") {
            return { ok: true as const, result: { hash: "e".repeat(64) } };
          }
          if (op === "rules.show") {
            return {
              ok: true as const,
              result: { line, source: "rules.json", rules: { version: 3 }, defaulted: [] },
            };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        showError: () => {},
        showReceipt: (msg: string) => receipts.push(msg),
        draw: () => {},
      });

      await ctrl.startRulesEdit();
      const ed = dom.doc.getElementById("rules-editor-input");
      assert.ok(ed !== null);
      ed.value = '{"version":3,"grants":[]}';

      // Switch to line-b while rules.check is in flight; rules.write must still target line-a.
      const saveP = ctrl.saveEditedRules();
      page.line = "line-b";
      releaseCheck();
      await saveP;

      const checkCall = calls.find((c) => c.op === "rules.check");
      const writeCall = calls.find((c) => c.op === "rules.write");
      assert.equal(checkCall?.argLine, "line-a");
      assert.equal(checkCall?.paramLine, "line-a");
      assert.equal(writeCall?.argLine, "line-a");
      assert.equal(writeCall?.paramLine, "line-a");
      assert.equal(
        calls.some((c) => c.op === "rules.show"),
        false,
      );
      assert.ok(receipts.some((r) => r.includes("line-a")));
    } finally {
      dom.restore();
    }
  });

  it("discards stale rules.check responses when a new edit session starts on another line", async () => {
    const dom = installFakeDom([
      "rules",
      "rules-verdict",
      "rules-edit-btn",
      "rules-save-btn",
      "rules-cancel-btn",
    ]);
    try {
      const writes: Record<string, unknown>[] = [];
      let releaseLineACheck!: () => void;
      const lineACheckGate = new Promise<void>((r) => {
        releaseLineACheck = r;
      });
      const textA = '{"version":3,"grants":[{"user":"lan:a"}]}';
      const textB = '{"version":3,"grants":[{"user":"lan:b"}]}';
      const page = {
        line: "line-a",
        rules: { version: 3, grants: [] },
        rulesRev: 1,
        rulesEditing: false,
        rulesEditText: "",
        rulesSourceHeading: "",
        rulesRawJson: '{"version":3}',
        rawAccountsList: [],
        localAccounts: [],
        localRawStatus: null,
        doctorWarnings: [],
      };
      const ctrl = createOpsViewController({
        page,
        el: dom.el as never,
        ask: (async (op: string, params?: Record<string, unknown>, line?: string | null) => {
          if (op === "rules.read") {
            return {
              ok: true as const,
              result: {
                path: `lines/${line}/rules.json`,
                text: line === "line-a" ? textA : textB,
                hash: line === "line-a" ? "a".repeat(64) : "b".repeat(64),
              },
            };
          }
          if (op === "rules.check") {
            if (line === "line-a") {
              await lineACheckGate;
              return {
                ok: true as const,
                result: {
                  ok: true,
                  problems: [],
                  widens: ["grants: a widened"],
                  lines: [],
                  takes_effect: true,
                  widens_sha256: "WIDENS_A",
                },
              };
            }
            return {
              ok: true as const,
              result: {
                ok: true,
                problems: [],
                widens: [],
                lines: [],
                takes_effect: true,
                widens_sha256: null,
              },
            };
          }
          if (op === "rules.write") {
            writes.push({ ...(params ?? {}), line });
            return { ok: true as const, result: { hash: "c".repeat(64) } };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        showError: () => {},
        showReceipt: () => {},
        draw: () => {},
      });

      await ctrl.startRulesEdit();
      const edA = dom.doc.getElementById("rules-editor-input");
      assert.ok(edA !== null);
      edA.value = textA;
      const saveAP = ctrl.saveEditedRules();

      // Switch to line-b and open a new edit session before line-a's rules.check resolves.
      page.line = "line-b";
      await ctrl.startRulesEdit();
      const edB = dom.doc.getElementById("rules-editor-input");
      assert.ok(edB !== null);
      const userDraftB = '{"version":3,"grants":[{"user":"lan:b-edited"}]}';
      edB.value = userDraftB;
      page.rulesEditText = userDraftB;

      // Resolve stale line-a widening check: must NOT overwrite line-b's editor, verdict, or pendingWidening.
      releaseLineACheck();
      await saveAP;

      assert.equal(page.rulesEditText, userDraftB);
      assert.equal(dom.doc.getElementById("rules-editor-input")?.value, userDraftB);
      assert.equal(dom.findAll(dom.el("rules"), (n) => n.className === "prop-widens").length, 0);
      assert.equal(dom.el("rules-verdict").hidden, true);
      assert.equal(writes.length, 0);
    } finally {
      dom.restore();
    }
  });

  it("preserves Saved verdict across loadRules and reports in-flight rules.write failure after line switch", async () => {
    const dom = installFakeDom([
      "rules",
      "rules-verdict",
      "rules-edit-btn",
      "rules-save-btn",
      "rules-cancel-btn",
    ]);
    try {
      const receipts: { msg: string; isError: boolean }[] = [];
      let releaseWrite!: () => void;
      let shouldFailWrite = false;
      const writeGate = new Promise<void>((r) => {
        releaseWrite = r;
      });
      const page = {
        line: "line-a",
        rules: { version: 3 },
        rulesRev: 1,
        rulesEditing: false,
        rulesEditText: "",
        rulesSourceHeading: "",
        rulesRawJson: '{"version":3}',
        rawAccountsList: [],
        localAccounts: [],
        localRawStatus: null,
        doctorWarnings: [],
      };
      const ctrl = createOpsViewController({
        page,
        el: dom.el as never,
        ask: (async (op: string, _params?: Record<string, unknown>, line?: string | null) => {
          if (op === "rules.read") {
            return {
              ok: true as const,
              result: {
                path: `lines/${line}/rules.json`,
                text: '{"version":3}',
                hash: "a".repeat(64),
              },
            };
          }
          if (op === "rules.check") {
            return {
              ok: true as const,
              result: {
                ok: true,
                problems: [],
                widens: [],
                lines: [],
                takes_effect: false,
                widens_sha256: null,
              },
            };
          }
          if (op === "rules.write") {
            if (shouldFailWrite) {
              await writeGate;
              return { ok: false as const, error: { code: "io_error", message: "disk full" } };
            }
            return { ok: true as const, result: { hash: "b".repeat(64) } };
          }
          if (op === "rules.show") {
            return {
              ok: true as const,
              result: { line, source: "rules.json", rules: { version: 3 }, defaulted: [] },
            };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        showError: () => {},
        showReceipt: (msg: string, isError = false) => receipts.push({ msg, isError }),
        draw: () => {},
      });

      // 1. Saved draft verdict survives loadRules() reload
      await ctrl.startRulesEdit();
      assert.equal(ctrl.isRulesDirty(), false);
      const ed1 = dom.doc.getElementById("rules-editor-input");
      assert.ok(ed1 !== null);
      ed1.value = '{"version":3,"note":"draft"}';
      assert.equal(ctrl.isRulesDirty(), true);
      await ctrl.saveEditedRules();
      const verdict = dom.doc.getElementById("rules-verdict");
      assert.equal(verdict?.hidden, false);
      const verdictText = dom
        .findAll(dom.el("rules-verdict"), () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(verdictText.includes("Saved draft"), verdictText);
      assert.ok(
        receipts.some((r) => !r.isError && r.msg.includes("line-a") && r.msg.includes("draft")),
      );

      // 2. In-flight rules.write failure after switching lines still reports line name
      shouldFailWrite = true;
      await ctrl.startRulesEdit();
      const ed2 = dom.doc.getElementById("rules-editor-input");
      assert.ok(ed2 !== null);
      ed2.value = '{"version":3,"note":"fail"}';
      const saveP = ctrl.saveEditedRules();
      await Promise.resolve();
      await Promise.resolve();
      page.line = "line-b";
      await ctrl.loadRules();
      releaseWrite();
      await saveP;
      assert.ok(
        receipts.some((r) => r.isError && r.msg.includes("line-a") && r.msg.includes("disk full")),
        `expected failure receipt naming line-a, got: ${JSON.stringify(receipts)}`,
      );
    } finally {
      dom.restore();
    }
  });

  it("treats in-flight rules.check during Save as saving until text changes or finishes", async () => {
    const dom = installFakeDom([
      "rules",
      "rules-verdict",
      "rules-edit-btn",
      "rules-save-btn",
      "rules-cancel-btn",
    ]);
    try {
      let releaseCheck!: () => void;
      const checkGate = new Promise<void>((r) => {
        releaseCheck = r;
      });
      const page = {
        line: "line-a",
        rules: { version: 3 },
        rulesRev: 1,
        rulesEditing: false,
        rulesEditText: "",
        rulesSourceHeading: "",
        rulesRawJson: '{"version":3}',
        rawAccountsList: [],
        localAccounts: [],
        localRawStatus: null,
        doctorWarnings: [],
      };
      const ctrl = createOpsViewController({
        page,
        el: dom.el as never,
        ask: (async (op: string) => {
          if (op === "rules.read") {
            return {
              ok: true as const,
              result: {
                path: "lines/line-a/rules.json",
                text: '{"version":3}',
                hash: "a".repeat(64),
              },
            };
          }
          if (op === "rules.check") {
            await checkGate;
            return {
              ok: true as const,
              result: {
                ok: true,
                problems: [],
                widens: [],
                lines: [],
                takes_effect: true,
                widens_sha256: null,
              },
            };
          }
          if (op === "rules.write") {
            return { ok: true as const, result: { hash: "b".repeat(64) } };
          }
          if (op === "rules.show") {
            return {
              ok: true as const,
              result: {
                line: "line-a",
                source: "rules.json",
                rules: { version: 3 },
                defaulted: [],
              },
            };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        showError: () => {},
        showReceipt: () => {},
        draw: () => {},
      });

      await ctrl.startRulesEdit();
      const ed = dom.doc.getElementById("rules-editor-input");
      assert.ok(ed !== null);
      ed.value = '{"version":3,"note":"saving"}';
      assert.equal(ctrl.hasInFlightRulesWrite(), false);
      const saveP = ctrl.saveEditedRules();
      assert.equal(ctrl.hasInFlightRulesWrite(), true);

      // Modifying text after clicking Save makes it dirty again so line switch confirms
      ed.value = '{"version":3,"note":"changed-again"}';
      assert.equal(ctrl.hasInFlightRulesWrite(), false);
      ed.value = '{"version":3,"note":"saving"}';
      assert.equal(ctrl.hasInFlightRulesWrite(), true);

      releaseCheck();
      await saveP;
      assert.equal(ctrl.hasInFlightRulesWrite(), false);
    } finally {
      dom.restore();
    }
  });

  it("retains widening draft and reports receipt naming original line on same-tick line switch, clearing on confirmed save", async () => {
    const dom = installFakeDom([
      "rules",
      "rules-verdict",
      "rules-edit-btn",
      "rules-save-btn",
      "rules-cancel-btn",
    ]);
    try {
      const receipts: { msg: string; isError: boolean }[] = [];
      const writes: Record<string, unknown>[] = [];
      let releaseCheck!: () => void;
      let releaseShowB!: () => void;
      const checkGate = new Promise<void>((r) => {
        releaseCheck = r;
      });
      const showBGate = new Promise<void>((r) => {
        releaseShowB = r;
      });
      let firstCheck = true;
      const originalA = '{"limits":{"seat_hour":57}}';
      const widenedA = '{"limits":{"seat_hour":87}}';
      const page = {
        line: "line-a",
        view: "dev",
        rules: { limits: { seat_hour: 57 } },
        rulesRev: 1,
        rulesEditing: false,
        rulesEditText: "",
        rulesSourceHeading: "",
        rulesRawJson: originalA,
        rawAccountsList: [],
        localAccounts: [],
        localRawStatus: null,
        doctorWarnings: [],
      };
      const ctrl = createOpsViewController({
        page,
        el: dom.el as never,
        ask: (async (op: string, params?: Record<string, unknown>, line?: string | null) => {
          if (op === "rules.read") {
            return {
              ok: true as const,
              result: {
                path: `lines/${line}/rules.json`,
                text: line === "line-a" ? originalA : '{"limits":{"seat_hour":60}}',
                hash: line === "line-a" ? "a".repeat(64) : "b".repeat(64),
              },
            };
          }
          if (op === "rules.check") {
            if (firstCheck) {
              firstCheck = false;
              await checkGate;
            }
            return {
              ok: true as const,
              result: {
                ok: true,
                problems: [],
                widens: ["limits.seat_hour: raised 57 -> 87"],
                lines: [],
                takes_effect: true,
                widens_sha256: "WIDENS_SHA_87",
              },
            };
          }
          if (op === "rules.write") {
            writes.push({ ...(params ?? {}), line });
            return { ok: true as const, result: { hash: "c".repeat(64) } };
          }
          if (op === "rules.show") {
            if (line === "line-b") await showBGate;
            return {
              ok: true as const,
              result: {
                line,
                source: `lines/${line}/rules.json`,
                rules:
                  line === "line-a"
                    ? { limits: { seat_hour: writes.length > 0 ? 87 : 57 } }
                    : { limits: { seat_hour: 60 } },
                defaulted: [],
              },
            };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        showError: () => {},
        showReceipt: (msg: string, isError = false) => receipts.push({ msg, isError }),
        draw: () => {},
      });

      await ctrl.startRulesEdit();
      const edA = dom.doc.getElementById("rules-editor-input");
      assert.ok(edA !== null);
      edA.value = widenedA;

      // Same tick: click Save on line-a, then switch to line-b before rules.check resolves.
      const saveP = ctrl.saveEditedRules();
      ctrl.stashRulesDraft();
      page.line = "line-b";
      const loadBP = ctrl.loadRules();

      // Resolve line-a widening check BEFORE line-b's rules.show completes.
      releaseCheck();
      await saveP;

      assert.equal(writes.length, 0, "widening check must not write without confirmation");
      assert.ok(
        receipts.some(
          (r) =>
            r.isError &&
            r.msg.includes("line-a") &&
            r.msg.toLowerCase().includes("widen") &&
            r.msg.toLowerCase().includes("confirm"),
        ),
        `expected widening receipt naming line-a, got: ${JSON.stringify(receipts)}`,
      );

      releaseShowB();
      await loadBP;
      assert.equal(page.rulesEditing, false);
      assert.equal(dom.el("rules-verdict").hidden, true);
      assert.equal(dom.findAll(dom.el("rules"), (n) => n.className === "prop-widens").length, 0);

      // Switch back to line-a: unsaved widening draft, widening warning box, and verdict are restored.
      page.line = "line-a";
      await ctrl.loadRules();
      assert.equal(page.rulesEditing, true);
      assert.equal(page.rulesEditText, widenedA);
      assert.equal(dom.doc.getElementById("rules-editor-input")?.value, widenedA);
      assert.equal(dom.findAll(dom.el("rules"), (n) => n.className === "prop-widens").length, 1);
      assert.equal(dom.el("rules-verdict").hidden, false);
      assert.equal(dom.el("rules-verdict").className, "rules-verdict is-bad");

      // Second Save on line-a confirms widening -> rules.write succeeds and clears the retained draft.
      await ctrl.saveEditedRules();
      assert.equal(writes.length, 1);
      assert.equal(writes[0]?.["line"], "line-a");
      assert.equal(writes[0]?.["widens_sha256"], "WIDENS_SHA_87");
      assert.equal(page.rulesEditing, false);

      // Switching away and back now stays in read-only mode (draft cleared on save success).
      page.line = "line-b";
      await ctrl.loadRules();
      page.line = "line-a";
      await ctrl.loadRules();
      assert.equal(page.rulesEditing, false);
      assert.equal(dom.doc.getElementById("rules-editor-input"), null);
    } finally {
      dom.restore();
    }
  });

  it("retains draft and reports receipt naming original line when rules.check fails after same-tick line switch, clearing on Cancel", async () => {
    const dom = installFakeDom([
      "rules",
      "rules-verdict",
      "rules-edit-btn",
      "rules-save-btn",
      "rules-cancel-btn",
    ]);
    try {
      const receipts: { msg: string; isError: boolean }[] = [];
      const writes: Record<string, unknown>[] = [];
      let releaseCheck!: () => void;
      const checkGate = new Promise<void>((r) => {
        releaseCheck = r;
      });
      const originalA = '{"limits":{"seat_hour":57}}';
      const brokenA = '{"limits":{"seat_hour":-1}}';
      const page = {
        line: "line-a",
        view: "dev",
        rules: { limits: { seat_hour: 57 } },
        rulesRev: 1,
        rulesEditing: false,
        rulesEditText: "",
        rulesSourceHeading: "",
        rulesRawJson: originalA,
        rawAccountsList: [],
        localAccounts: [],
        localRawStatus: null,
        doctorWarnings: [],
      };
      const ctrl = createOpsViewController({
        page,
        el: dom.el as never,
        ask: (async (op: string, params?: Record<string, unknown>, line?: string | null) => {
          if (op === "rules.read") {
            return {
              ok: true as const,
              result: {
                path: `lines/${line}/rules.json`,
                text: originalA,
                hash: "a".repeat(64),
              },
            };
          }
          if (op === "rules.check") {
            await checkGate;
            return {
              ok: true as const,
              result: {
                ok: false,
                problems: [{ severity: "error", message: "seat_hour must be positive" }],
                widens: null,
                lines: null,
                takes_effect: null,
                widens_sha256: null,
              },
            };
          }
          if (op === "rules.write") {
            writes.push({ ...(params ?? {}), line });
            return { ok: true as const, result: { hash: "c".repeat(64) } };
          }
          if (op === "rules.show") {
            return {
              ok: true as const,
              result: {
                line,
                source: `lines/${line}/rules.json`,
                rules: { limits: { seat_hour: 57 } },
                defaulted: [],
              },
            };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        showError: () => {},
        showReceipt: (msg: string, isError = false) => receipts.push({ msg, isError }),
        draw: () => {},
      });

      await ctrl.startRulesEdit();
      const edA = dom.doc.getElementById("rules-editor-input");
      assert.ok(edA !== null);
      edA.value = brokenA;

      // Same tick: click Save on line-a, then switch to line-b.
      const saveP = ctrl.saveEditedRules();
      ctrl.stashRulesDraft();
      page.line = "line-b";
      const loadBP = ctrl.loadRules();
      await loadBP;

      // Resolve line-a failing check after line-b is already shown.
      releaseCheck();
      await saveP;

      assert.equal(writes.length, 0, "failed rules.check must not call rules.write");
      assert.ok(
        receipts.some(
          (r) =>
            r.isError && r.msg.includes("line-a") && r.msg.includes("seat_hour must be positive"),
        ),
        `expected failure receipt naming line-a, got: ${JSON.stringify(receipts)}`,
      );
      // line-b's UI was not polluted by line-a's error verdict.
      assert.equal(page.rulesEditing, false);
      assert.equal(dom.el("rules-verdict").hidden, true);

      // Switch back to line-a: unsaved text and check error verdict are restored.
      page.line = "line-a";
      await ctrl.loadRules();
      assert.equal(page.rulesEditing, true);
      assert.equal(page.rulesEditText, brokenA);
      assert.equal(dom.doc.getElementById("rules-editor-input")?.value, brokenA);
      assert.equal(dom.el("rules-verdict").hidden, false);
      assert.equal(dom.el("rules-verdict").className, "rules-verdict is-bad");
      assert.ok(dom.el("rules-verdict").title.includes("seat_hour must be positive"));

      // Explicit Cancel discards the draft so switching away and back stays read-only.
      ctrl.cancelRulesEdit();
      assert.equal(page.rulesEditing, false);
      page.line = "line-b";
      await ctrl.loadRules();
      page.line = "line-a";
      await ctrl.loadRules();
      assert.equal(page.rulesEditing, false);
      assert.equal(dom.doc.getElementById("rules-editor-input"), null);
    } finally {
      dom.restore();
    }
  });

  it("completes a valid non-widening save even when target line's rules.show resolves first, and surfaces errors on rejects/file_changed", async () => {
    const dom = installFakeDom([
      "rules",
      "rules-verdict",
      "rules-edit-btn",
      "rules-save-btn",
      "rules-cancel-btn",
    ]);
    try {
      const receipts: { msg: string; isError: boolean }[] = [];
      const writes: Record<string, unknown>[] = [];
      let releaseCheck!: () => void;
      const checkGate = new Promise<void>((r) => {
        releaseCheck = r;
      });
      let mode: "ok" | "file_changed" | "throw" = "ok";
      const page = {
        line: "line-a",
        view: "dev",
        rules: { limits: { seat_hour: 60 } },
        rulesRev: 1,
        rulesEditing: false,
        rulesEditText: "",
        rulesSourceHeading: "",
        rulesRawJson: '{"limits":{"seat_hour":60}}',
        rawAccountsList: [],
        localAccounts: [],
        localRawStatus: null,
        doctorWarnings: [],
      };
      const ctrl = createOpsViewController({
        page,
        el: dom.el as never,
        ask: (async (op: string, params?: Record<string, unknown>, line?: string | null) => {
          if (op === "rules.read") {
            return {
              ok: true as const,
              result: {
                path: `lines/${line}/rules.json`,
                text: '{"limits":{"seat_hour":60}}',
                hash: "a".repeat(64),
              },
            };
          }
          if (op === "rules.check") {
            if (mode === "ok") {
              await checkGate;
              return {
                ok: true as const,
                result: {
                  ok: true,
                  problems: [],
                  widens: [],
                  lines: ["limits.seat_hour: lowered 60 -> 50"],
                  takes_effect: true,
                  widens_sha256: null,
                },
              };
            }
            if (mode === "file_changed") {
              return {
                ok: false as const,
                error: { code: "file_changed", message: "changed on disk" },
              };
            }
            throw new Error("network down");
          }
          if (op === "rules.write") {
            writes.push({ ...(params ?? {}), line });
            return { ok: true as const, result: { hash: "d".repeat(64) } };
          }
          if (op === "rules.show") {
            return {
              ok: true as const,
              result: {
                line,
                source: `lines/${line}/rules.json`,
                rules: { limits: { seat_hour: 50 } },
                defaulted: [],
              },
            };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        showError: () => {},
        showReceipt: (msg: string, isError = false) => receipts.push({ msg, isError }),
        draw: () => {},
      });

      // 1. Valid non-widening save succeeds even if line-b finishes loadRules() before rules.check resolves.
      await ctrl.startRulesEdit();
      const ed1 = dom.doc.getElementById("rules-editor-input");
      assert.ok(ed1 !== null);
      ed1.value = '{"limits":{"seat_hour":50}}';
      const saveP = ctrl.saveEditedRules();
      ctrl.stashRulesDraft();
      page.line = "line-b";
      await ctrl.loadRules();
      releaseCheck();
      await saveP;

      assert.equal(writes.length, 1);
      assert.equal(writes[0]?.["line"], "line-a");
      assert.ok(receipts.some((r) => !r.isError && r.msg.includes("line-a")));
      // Draft cleared after save succeeded
      page.line = "line-a";
      await ctrl.loadRules();
      assert.equal(page.rulesEditing, false);

      // 2. file_changed while switched away retains draft + reports line-a in receipt
      mode = "file_changed";
      await ctrl.startRulesEdit();
      const ed2 = dom.doc.getElementById("rules-editor-input");
      assert.ok(ed2 !== null);
      const staleDraft = '{"limits":{"seat_hour":45}}';
      ed2.value = staleDraft;
      const saveFcP = ctrl.saveEditedRules();
      ctrl.stashRulesDraft();
      page.line = "line-b";
      await ctrl.loadRules();
      await saveFcP;
      assert.ok(
        receipts.some(
          (r) => r.isError && r.msg.includes("line-a") && r.msg.includes("file_changed"),
        ),
      );
      page.line = "line-a";
      await ctrl.loadRules();
      assert.equal(page.rulesEditing, true);
      assert.equal(dom.doc.getElementById("rules-editor-input")?.value, staleDraft);

      // 3. Rejected ask() while switched away retains draft + reports line-a in receipt
      mode = "throw";
      const ed3 = dom.doc.getElementById("rules-editor-input");
      assert.ok(ed3 !== null);
      const throwDraft = '{"limits":{"seat_hour":40}}';
      ed3.value = throwDraft;
      const saveThrowP = ctrl.saveEditedRules();
      ctrl.stashRulesDraft();
      page.line = "line-b";
      await ctrl.loadRules();
      await saveThrowP;
      assert.ok(
        receipts.some(
          (r) => r.isError && r.msg.includes("line-a") && r.msg.includes("network down"),
        ),
      );
      page.line = "line-a";
      await ctrl.loadRules();
      assert.equal(page.rulesEditing, true);
      assert.equal(dom.doc.getElementById("rules-editor-input")?.value, throwDraft);
    } finally {
      dom.restore();
    }
  });

  it("keeps reopened editor base hash intact when an in-flight rules.write returns after Cancel -> Edit", async () => {
    const dom = installFakeDom([
      "rules",
      "rules-verdict",
      "rules-edit-btn",
      "rules-save-btn",
      "rules-cancel-btn",
    ]);
    try {
      const receipts: { msg: string; isError: boolean }[] = [];
      const checks: Record<string, unknown>[] = [];
      const writes: Record<string, unknown>[] = [];
      const initialText = '{"limits":{"seat_hour":60}}';
      const initialHash = "a".repeat(64);
      const textX = '{"limits":{"seat_hour":50}}';
      const hashX = "b".repeat(64);
      const textY = '{"limits":{"seat_hour":55}}';
      let diskText = initialText;
      let diskHash = initialHash;
      let releaseWrite!: () => void;
      let writeGate = new Promise<void>((r) => {
        releaseWrite = r;
      });
      let writeStarted!: () => void;
      let writeStartedP = new Promise<void>((r) => {
        writeStarted = r;
      });
      let blockNextWrite = true;
      let nextWriteHash = hashX;

      const page = {
        line: "line-a",
        view: "dev",
        rules: { limits: { seat_hour: 60 } },
        rulesRev: 1,
        rulesEditing: false,
        rulesEditText: "",
        rulesSourceHeading: "",
        rulesRawJson: initialText,
        rawAccountsList: [],
        localAccounts: [],
        localRawStatus: null,
        doctorWarnings: [],
      };
      const ctrl = createOpsViewController({
        page,
        el: dom.el as never,
        ask: (async (op: string, params?: Record<string, unknown>, line?: string | null) => {
          if (op === "rules.read") {
            return {
              ok: true as const,
              result: {
                path: `lines/${line}/rules.json`,
                text: diskText,
                hash: diskHash,
              },
            };
          }
          if (op === "rules.check") {
            checks.push({ ...(params ?? {}), line });
            if (params?.["base_hash"] !== diskHash) {
              return {
                ok: false as const,
                error: { code: "file_changed", message: "rules file changed since rules.read" },
              };
            }
            return {
              ok: true as const,
              result: {
                ok: true,
                problems: [],
                widens: [],
                lines: [],
                takes_effect: true,
                widens_sha256: null,
              },
            };
          }
          if (op === "rules.write") {
            writes.push({ ...(params ?? {}), line });
            if (blockNextWrite) {
              blockNextWrite = false;
              writeStarted();
              await writeGate;
            }
            if (params?.["base_hash"] !== diskHash) {
              return {
                ok: false as const,
                error: { code: "file_changed", message: "rules file changed since rules.read" },
              };
            }
            diskText = String(params?.["text"] ?? "");
            diskHash = nextWriteHash;
            return { ok: true as const, result: { hash: diskHash } };
          }
          if (op === "rules.show") {
            return {
              ok: true as const,
              result: {
                line,
                source: `lines/${line}/rules.json`,
                rules: JSON.parse(diskText),
                defaulted: [],
              },
            };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        showError: () => {},
        showReceipt: (msg: string, isError = false) => receipts.push({ msg, isError }),
        draw: () => {},
      });

      // 1. Change to X and click Save; pause while rules.write is in flight.
      await ctrl.startRulesEdit();
      const ed1 = dom.doc.getElementById("rules-editor-input");
      assert.ok(ed1 !== null);
      ed1.value = textX;
      const saveXP = ctrl.saveEditedRules();
      await writeStartedP;

      // 2. Click Cancel, then Edit again: reads the old text and old base_hash.
      ctrl.cancelRulesEdit();
      assert.equal(page.rulesEditing, false);
      await ctrl.startRulesEdit();
      const ed2 = dom.doc.getElementById("rules-editor-input");
      assert.ok(ed2 !== null);
      assert.equal(ed2.value, initialText);
      assert.equal(ctrl.isRulesDirty(), false);

      // 3. First rules.write returns success (X is now on disk): must report saved receipt
      //    but leave the reopened editor text, draft, and base_hash untouched.
      releaseWrite();
      await saveXP;

      assert.ok(
        receipts.some((r) => !r.isError && r.msg.includes("Saved rules for line-a")),
        `expected saved receipt naming line-a, got: ${JSON.stringify(receipts)}`,
      );
      assert.equal(page.rulesEditing, true);
      assert.equal(page.rulesEditText, initialText);
      assert.equal(dom.doc.getElementById("rules-editor-input")?.value, initialText);
      assert.equal(ctrl.isRulesDirty(), false);

      // 4. Edit slightly to Y and Save: must still send initialHash and hit file_changed
      //    instead of silently overwriting X on disk.
      ed2.value = textY;
      await ctrl.saveEditedRules();

      assert.equal(checks.length, 2);
      assert.equal(checks[1]?.["base_hash"], initialHash);
      assert.equal(writes.length, 1, "second save must not overwrite X after file_changed");
      assert.equal(diskText, textX);
      assert.ok(
        receipts.some(
          (r) => r.isError && r.msg.includes("line-a") && r.msg.includes("file_changed"),
        ),
        `expected file_changed receipt naming line-a, got: ${JSON.stringify(receipts)}`,
      );
      assert.equal(dom.el("rules-verdict").hidden, false);
      assert.equal(dom.el("rules-verdict").className, "rules-verdict is-bad");
      assert.equal(dom.doc.getElementById("rules-editor-input")?.value, textY);

      // 5. Cancel while rules.write is in flight without reopening Edit leaves read-only state intact.
      ctrl.cancelRulesEdit();
      await ctrl.startRulesEdit();
      const ed3 = dom.doc.getElementById("rules-editor-input");
      assert.ok(ed3 !== null);
      assert.equal(ed3.value, textX);
      writeGate = new Promise<void>((r) => {
        releaseWrite = r;
      });
      writeStartedP = new Promise<void>((r) => {
        writeStarted = r;
      });
      blockNextWrite = true;
      nextWriteHash = "c".repeat(64);
      ed3.value = textY;
      const saveYP = ctrl.saveEditedRules();
      await writeStartedP;
      ctrl.cancelRulesEdit();
      assert.equal(page.rulesEditing, false);
      assert.equal(ctrl.getEditingLine(), null);
      const receiptsBefore = receipts.length;
      releaseWrite();
      await saveYP;
      assert.equal(page.rulesEditing, false);
      assert.equal(ctrl.getEditingLine(), null);
      assert.equal(dom.doc.getElementById("rules-editor-input"), null);
      assert.ok(
        receipts
          .slice(receiptsBefore)
          .some((r) => !r.isError && r.msg.includes("Saved rules for line-a")),
        `expected saved receipt after Cancel-only, got: ${JSON.stringify(receipts.slice(receiptsBefore))}`,
      );
    } finally {
      dom.restore();
    }
  });

  describe("message delivery and work-time statistics on the page (log.stats, #897)", () => {
    it("formats durations identically to cli/commands/stats.ts took() and shows '-' for null or n < 10 P90", () => {
      const say = statsWords("en");
      const samples = [
        0,
        40,
        1_500,
        1_620,
        9_960,
        48_400,
        59_600,
        600_000,
        3_600_000,
        40 * 3_600_000,
        3 * 86_400_000,
      ];
      assert.deepEqual(
        samples.map((ms) => formatStatsTook(ms)),
        samples.map((ms) => cliStatsTook(ms, say)),
      );
      assert.equal(formatStatsTook(null), "-");
      assert.equal(formatStatsTook(undefined), "-");
      assert.equal(formatStatsTook(Number.NaN), "-");
    });

    it("round-trips real statsOf() from Store: separates while free vs waited for a turn vs answered in, hides foreign seat names under others, notes clamped from horizon, and never leaks message text", async (t) => {
      const w = await world(t);
      for (const s of ["fe", "ops"]) await w.seat(s);
      const db = (w.store as unknown as { db: DatabaseSync }).db;
      const baseT = Date.parse("2026-12-27T08:00:00.000Z");
      const at = (ms: number) => new Date(baseT + ms).toISOString();
      const dayMs = 86_400_000;
      let seq = 0;

      const putEvent = (ms: number, type: string, more: Record<string, string | number>) => {
        const row = { ts: at(ms), type, line: "team", ...more };
        const keys = Object.keys(row);
        db.prepare(
          `INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
        ).run(...(Object.values(row) as (string | number)[]));
      };
      const putState = (ms: number, seat: string, reason: string) =>
        putEvent(ms, "state", { seat, reason });
      const fromJson = (seat: string) =>
        JSON.stringify({ kind: "seat", name: seat, instance: "1.1" });
      const putSent = (
        by: string,
        to: string,
        [accepted, queued, handed]: [number, number | null, number | null],
        more: { mode?: string; urgent?: true; reply_to?: string } = {},
      ) => {
        const id = `01UISTAT${String(++seq).padStart(18, "0")}`;
        const subject = `seat.${to}`;
        const urgent = more.urgent === true ? { urgent: 1 } : {};
        putEvent(accepted, "accepted", {
          message_id: id,
          subject,
          from_json: fromJson(by),
          ...urgent,
        });
        db.prepare(
          `INSERT INTO messages (id, line, ts, subject, from_kind, from_name, origin, deliver, reply_to, refs, body)
           VALUES (?, 'team', ?, ?, 'seat', ?, 'session', 'now', ?, '[]', 'TOP_SECRET_MESSAGE_BODY_897')`,
        ).run(id, at(accepted), subject, by, more.reply_to ?? null);
        if (queued !== null) {
          db.prepare(
            `INSERT INTO deliveries (message_id, line, seat, sender, bytes, ceiling, stage, updated, queued_at)
             VALUES (?, 'team', ?, ?, 1, 'now', 'handed', ?, ?)`,
          ).run(id, to, `seat:${by}`, at(accepted), at(queued));
        }
        if (handed !== null) {
          putEvent(handed, "handed", {
            message_id: id,
            seat: to,
            subject,
            from_json: fromJson(by),
            mode: more.mode ?? "now",
            ...urgent,
          });
        }
        return id;
      };

      putState(-dayMs * 2, "fe", "idle");
      putState(-dayMs * 2, "ops", "idle");
      // 11 free deliveries to `fe` (`n >= 10`, so `most` 90th percentile is present)
      for (let i = 0; i < 11; i++) {
        const q = i * 4_000;
        const msgId = putSent("ops", "fe", [q, q, q + 1_500 + i * 50]);
        if (i < 3) {
          putSent("fe", "ops", [q + 180_000, q + 180_000, q + 181_500], { reply_to: msgId });
        }
      }
      // 2 intentional turn-hold deliveries to `fe` (`n < 10`, so `turn.most === null` -> '-')
      putState(60_000, "fe", "working");
      putSent("ops", "fe", [62_000, 62_000, 110_000]);
      putSent("ops", "fe", [65_000, 65_000, 110_000]);
      putState(109_900, "fe", "idle");
      // Untimed urgent + passive along + rejected & queue-dropped non-deliveries
      putSent("ops", "fe", [130_000, 130_000, 130_040], { urgent: true });
      putSent("ops", "fe", [140_000, 140_000, 200_000], { mode: "passive" });
      putEvent(210_000, "rejected", {
        subject: "seat.fe",
        from_json: fromJson("ops"),
      });
      putEvent(215_000, "expired", {
        seat: "fe",
        subject: "seat.fe",
        reason: "dropped",
        from_json: fromJson("ops"),
      });
      // Foreign collaborators on shared line (`bob-secret`, `carol-hidden`, and unknown `mystery-peer`)
      putSent("bob-secret", "fe", [220_000, null, null]);
      putSent("fe", "carol-hidden", [225_000, null, null]);
      putSent("mystery-peer", "bob-secret", [230_000, null, null]);

      const collaborators = [
        { user: "lan:bob", prefix: "bob-" },
        { user: "lan:carol", prefix: "carol-" },
      ];
      const ownerOf = (name: string) =>
        name === "mystery-peer"
          ? unknownUser(name)
          : (collaborators.find((c) => name.startsWith(c.prefix))?.user ?? null);

      // Simulate `7d` requested while this computer's run log only goes back 24h (`baseT - dayMs`).
      const realWireStats: Stats = await statsOf(
        {
          store: w.store,
          parties: () => ({ collaborators, ownerOf }),
          self: () => null,
          seatNames: () => ["fe", "ops"],
          gatherMs: 1_500,
          now: () => baseT + 300_000,
        },
        "team",
        baseT - dayMs,
      );

      const normalized = normalizeLogStats(realWireStats);
      assert.ok(normalized !== null, "real statsOf() output must normalize cleanly");
      assert.equal(isStatsLogClamped(normalized, 7 * dayMs), true);
      assert.equal(isStatsLogClamped(normalized, dayMs + 300_000), false);

      // Even if a buggy caller passed a name on `kind: "others"`, normalizeLogStats strips it to null.
      const forged = normalizeLogStats({
        ...realWireStats,
        pairs: [
          {
            from: { kind: "others", name: "leaked-foreign-seat" },
            to: { kind: "seat", name: "fe" },
            n: 5,
          },
        ],
      });
      assert.equal(forged?.pairs[0]?.from.name, null);
      assert.equal(
        formatStatsParty({ kind: "others", name: "leaked" as never }),
        "other people's seats",
      );

      const dom = installFakeDom(["stats-panel", "stats-scope", "stats-body"]);
      try {
        const openedSeats: Array<{ seat: string; line: string }> = [];
        renderOpsStatsView(
          dom.doc as never,
          { bodyEl: dom.el("stats-body") as never, scopeEl: dom.el("stats-scope") as never },
          {
            windowId: "7d",
            line: "team",
            loading: false,
            unsupported: false,
            errorText: null,
            stats: normalized,
          },
          {
            onOpenSeat: (seat, ln) => openedSeats.push({ seat, line: ln }),
          },
        );

        const scopeText = dom.el("stats-scope").textContent;
        const fromLabel = formatStatsLocalMoment(realWireStats.from);
        assert.ok(scopeText.includes("line team, the last 7 days, seats on this computer"));
        assert.ok(scopeText.includes(`from ${fromLabel}`));

        const allText = dom
          .findAll(dom.el("stats-body"), () => true)
          .map((n) => n.textContent)
          .join(" ");

        // 1. Clamped horizon warning when 7d is requested on a 1-day log
        assert.ok(
          allText.includes(`The log goes back to ${fromLabel} only: no more is counted.`),
          allText,
        );

        // 2. While free (with gather_ms note) vs Waited for a turn vs Answered in kept strictly apart
        assert.ok(allText.includes("While free"));
        assert.ok(allText.includes("Waited for a turn"));
        assert.ok(allText.includes("Answered in"));
        assert.ok(
          allText.includes(
            "while free: how fast batolin is; 1.5 s of it is kept on purpose, for more to go along.",
          ),
        );
        assert.ok(allText.includes("-: too few messages to say."));
        assert.ok(
          allText.includes("@fe: 2 more were not timed: 1 urgent, 1 went along with others."),
        );
        assert.ok(allText.includes("not delivered: 2 (1 refused, 1 taken out by you)"), allText);

        // `fe` has n=11 free (`data-most-ms` present) and n=2 turn (`data-most-ms` absent, cell text '-')
        const feRow = dom.findAll(
          dom.el("stats-body"),
          (n) => n.getAttribute("data-stats-seat") === "fe",
        )[0];
        assert.ok(feRow);
        const freeSvg = dom.findAll(feRow, (n) =>
          (n.getAttribute("class") ?? "").includes("stats-range-svg is-free"),
        )[0];
        const turnSvg = dom.findAll(feRow, (n) =>
          (n.getAttribute("class") ?? "").includes("stats-range-svg is-turn"),
        )[0];
        assert.ok(freeSvg?.getAttribute("data-most-ms"), "n >= 10 draws 9 in 10 range bar");
        assert.equal(turnSvg?.getAttribute("data-most-ms"), null, "n < 10 omits 9 in 10 range bar");
        const turnMostCell = dom.findAll(
          feRow,
          (n) => n.getAttribute("data-stat-kind") === "turn-most",
        )[0];
        assert.equal(turnMostCell?.textContent, "-");

        // `ops` has 0 turn waits (`turn.half === null`) -> zero SVG range bar drawn for turn
        const opsRow = dom.findAll(
          dom.el("stats-body"),
          (n) => n.getAttribute("data-stats-seat") === "ops",
        )[0];
        assert.ok(opsRow);
        assert.equal(
          dom.findAll(opsRow, (n) =>
            (n.getAttribute("class") ?? "").includes("stats-range-svg is-turn"),
          ).length,
          0,
          "null duration must never render a fake progress bar",
        );

        // Clicking `@fe` opens Seat Drawer for `fe` on `team`
        dom.findAll(feRow, (n) => n.className.includes("stats-seat-btn"))[0]?.dispatch("click");
        assert.deepEqual(openedSeats, [{ seat: "fe", line: "team" }]);

        // 3. Privacy redlines: `other people's seats` shown, zero foreign seat names, zero message text
        assert.ok(allText.includes("other people's seats"), allText);
        assert.equal(allText.includes("bob-secret"), false, "must never name collaborator seat");
        assert.equal(allText.includes("carol-hidden"), false, "must never name collaborator seat");
        assert.equal(allText.includes("mystery-peer"), false, "must never name unknown owner seat");
        assert.equal(
          allText.includes("TOP_SECRET_MESSAGE_BODY_897"),
          false,
          "must never contain message text",
        );
      } finally {
        dom.restore();
      }

      // Format helpers edge checks
      assert.equal(
        formatSeatUntimedNote({
          seat: "quiet",
          received: 1,
          sent: 0,
          free: { n: 1, half: 1500, most: null },
          turn: { n: 0, half: null, most: null },
          otherwise: { not_open: 0, failed: 0, limited: 0 },
          urgent: 0,
          along: 0,
          unclear: 0,
          answered: { n: 0, half: null, most: null },
        }),
        null,
      );
      assert.equal(
        formatNotDeliveredSummary({ rejected: 0, expired: 0, dropped: 0, not_sent: 0, failed: 0 }),
        null,
      );
      assert.ok(formatDrawerSeatStatsSummary(normalized, "fe") !== null);
    });

    it("handles Ops window switching, Seat Drawer 24h local-seat summary & jump to Ops, remote/foreign seat hiding, and older-process not_listed fallback", async () => {
      const dom = installFakeDom([
        "stats-panel",
        "stats-scope",
        "stats-windows",
        "stats-body",
        "drawer-stats-sec",
      ]);
      try {
        const nowFixed = Date.parse("2026-12-27T12:00:00.000Z");
        const pageState = {
          line: "my-fleet" as string | null,
          view: "now",
          connected: true,
        };
        const askedCalls: Array<{ line: string | null; from: string }> = [];
        let mode: "ok" | "not_listed" = "ok";

        const ask = async (
          op: string,
          params: Record<string, unknown> = {},
          line?: string | null,
        ) => {
          assert.equal(op, "log.stats");
          askedCalls.push({ line: line ?? null, from: String(params["from"] ?? "") });
          if (mode === "not_listed") {
            return { ok: false, status: 403, error: { code: "not_listed" } };
          }
          const sample: Stats = {
            line: line ?? "my-fleet",
            from: String(params["from"]),
            to: new Date(nowFixed).toISOString(),
            gather_ms: 1_500,
            seats: [
              {
                seat: "ui",
                received: 14,
                sent: 11,
                free: { n: 12, half: 1_540, most: 2_100 },
                turn: { n: 2, half: 42_000, most: null },
                otherwise: { not_open: 0, failed: 0, limited: 0 },
                urgent: 0,
                along: 0,
                unclear: 0,
                answered: { n: 10, half: 180_000, most: 420_000 },
              },
              {
                seat: "idle-local",
                received: 0,
                sent: 0,
                free: { n: 0, half: null, most: null },
                turn: { n: 0, half: null, most: null },
                otherwise: { not_open: 0, failed: 0, limited: 0 },
                urgent: 0,
                along: 0,
                unclear: 0,
                answered: { n: 0, half: null, most: null },
              },
            ],
            pairs: [
              { from: { kind: "person", name: null }, to: { kind: "seat", name: "ui" }, n: 8 },
            ],
            pairs_more: 0,
            not_delivered: { rejected: 0, expired: 0, dropped: 0, not_sent: 0, failed: 0 },
          };
          return { ok: true, result: sample };
        };

        const opsStats = createOpsStatsController({
          doc: dom.doc as never,
          page: pageState,
          el: (id) => dom.el(id) as never,
          ask: ask as never,
          now: () => nowFixed,
        });

        // 1. Does not poll log.stats in the background while viewing Board (`view === "now"`)
        await opsStats.refresh();
        assert.equal(askedCalls.length, 0);

        // 2. Loads 24h stats on entering Ops (`view === "dev"`), and switches cleanly to `1h`
        pageState.view = "dev";
        await opsStats.refresh();
        assert.equal(askedCalls.length, 1);
        assert.equal(
          Date.parse(new Date(nowFixed).toISOString()) - Date.parse(askedCalls[0]?.from ?? ""),
          86_400_000,
        );
        opsStats.setWindow("1h");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(askedCalls.length, 2);
        assert.equal(
          Date.parse(new Date(nowFixed).toISOString()) - Date.parse(askedCalls[1]?.from ?? ""),
          3_600_000,
        );

        // 3. Seat Drawer 24h summary: shows for active local seat, hides for remote / foreign / zero-activity seats, and jumps to Ops -> Stats
        let openTarget: {
          line: string | null;
          seat: string | null;
          seatObj: Record<string, unknown> | undefined;
          localDevice: string;
          me: string;
          connected: boolean;
        } = {
          line: "my-fleet",
          seat: "ui",
          seatObj: {
            seat: "ui",
            user: "alice",
            device_name: "alice-laptop",
            host: "antigravity",
            state: "working",
            instance: "inst-ui",
          },
          localDevice: "alice-laptop",
          me: "alice",
          connected: true,
        };
        const jumpedLines: string[] = [];
        const drawerStats = createDrawerStatsBlock({
          doc: dom.doc as never,
          ask: ask as never,
          box: dom.el("drawer-stats-sec") as never,
          open: () => openTarget,
          onOpenOpsStats: (ln) => {
            jumpedLines.push(ln);
            opsStats.focusPanel();
          },
          now: () => nowFixed,
        });

        await drawerStats.refresh();
        assert.equal(dom.el("drawer-stats-sec").hidden, false);
        const drawerText = dom
          .findAll(dom.el("drawer-stats-sec"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.match(drawerText, /Last 24h/);
        assert.match(drawerText, /14 received · 11 sent/);
        assert.match(drawerText, /while free 1\.5 s \(9 in 10: 2\.1 s\)/);
        assert.match(drawerText, /answered in 3 min \(9 in 10: 7 min\)/);

        dom
          .findAll(dom.el("drawer-stats-sec"), (n) => n.id === "drawer-open-stats-btn")[0]
          ?.dispatch("click");
        assert.deepEqual(jumpedLines, ["my-fleet"]);

        // Remote seat on another computer -> hidden without asking log.stats
        const beforeRemoteCalls = askedCalls.length;
        openTarget = {
          ...openTarget,
          seat: "bench",
          seatObj: {
            seat: "bench",
            user: "alice",
            device_name: "linux-box",
            host: "claude-code",
            state: "idle",
            instance: "inst-bench",
          },
        };
        await drawerStats.refresh();
        assert.equal(dom.el("drawer-stats-sec").hidden, true);
        assert.equal(
          askedCalls.length,
          beforeRemoteCalls,
          "never queries local log.stats for remote seat",
        );

        // Zero-activity local seat -> hidden
        openTarget = {
          ...openTarget,
          seat: "idle-local",
          seatObj: {
            seat: "idle-local",
            user: "alice",
            device_name: "alice-laptop",
            host: "claude-code",
            state: "idle",
            instance: "inst-idle",
          },
        };
        await drawerStats.refresh();
        assert.equal(dom.el("drawer-stats-sec").hidden, true);

        // 4. Older local process (`not_listed`) degrades gracefully in Ops and hides in Seat Drawer
        mode = "not_listed";
        await opsStats.refresh({ force: true });
        const unsupportedText = dom
          .findAll(dom.el("stats-body"), (n) => n.tag === "p")
          .map((n) => n.textContent)
          .join(" ")
          .trim();
        assert.equal(unsupportedText, STATS_UNSUPPORTED_NOTE);
      } finally {
        dom.restore();
      }
    });

    it("refetches stale figures when returning to Ops (clock + hidden records), clears old 24h figures while 7d is in flight, and uses longer live pauses for 24h/7d (#897)", async (t) => {
      t.mock.timers.enable({
        apis: ["Date", "setTimeout"],
        now: Date.parse("2026-12-27T12:00:00.000Z"),
      });
      const dom = installFakeDom(["stats-panel", "stats-scope", "stats-windows", "stats-body"]);
      try {
        let clockMs = Date.parse("2026-12-27T12:00:00.000Z");
        const pageState = {
          line: "my-fleet" as string | null,
          view: "dev",
          connected: true,
        };
        const askedCalls: Array<{ line: string | null; from: string }> = [];
        let holdNextResponse = false;
        let resolveHeld: ((res: unknown) => void) | null = null;

        const makeStats = (fromIso: string, recvCount: number): Stats => ({
          line: "my-fleet",
          from: fromIso,
          to: new Date(clockMs).toISOString(),
          gather_ms: 1_500,
          seats: [
            {
              seat: "ui",
              received: recvCount,
              sent: 4,
              free: { n: 6, half: 1_200, most: null },
              turn: { n: 0, half: null, most: null },
              otherwise: { not_open: 0, failed: 0, limited: 0 },
              urgent: 0,
              along: 0,
              unclear: 0,
              answered: { n: 4, half: 90_000, most: null },
            },
          ],
          pairs: [],
          pairs_more: 0,
          not_delivered: { rejected: 0, expired: 0, dropped: 0, not_sent: 0, failed: 0 },
        });

        const ask = async (
          _op: string,
          params: Record<string, unknown> = {},
          line?: string | null,
        ) => {
          const from = String(params["from"] ?? "");
          askedCalls.push({ line: line ?? null, from });
          if (holdNextResponse) {
            return await new Promise((resolve) => {
              resolveHeld = resolve;
            });
          }
          return { ok: true, result: makeStats(from, askedCalls.length * 10) };
        };

        const opsStats = createOpsStatsController({
          doc: dom.doc as never,
          page: pageState,
          el: (id) => dom.el(id) as never,
          ask: ask as never,
          now: () => clockMs,
        });

        // 1. Initial load in Ops (`24h`)
        await opsStats.refresh();
        assert.equal(askedCalls.length, 1);
        assert.match(dom.el("stats-scope").textContent, /the last 24 hours/);

        // Leaving Ops and coming back within 20s (< STATS_MAX_AGE_MS) with no events reuses fresh cache
        pageState.view = "now";
        clockMs += 20_000;
        pageState.view = "dev";
        await opsStats.refresh();
        assert.equal(askedCalls.length, 1);

        // Leaving Ops and coming back 6 hours later (>= STATS_MAX_AGE_MS) refetches log.stats with new horizon
        pageState.view = "now";
        clockMs += 6 * 3_600_000;
        pageState.view = "dev";
        await opsStats.refresh();
        assert.equal(
          askedCalls.length,
          2,
          "returning to Ops after figures go stale must refetch log.stats",
        );
        assert.equal(
          clockMs - Date.parse(askedCalls[1]?.from ?? ""),
          86_400_000,
          "refetched 24h window uses current clock",
        );

        // Receiving a live event while Ops is hidden does NOT poll in background, and refetches immediately on return
        pageState.view = "now";
        clockMs += 5_000;
        opsStats.onRecord("my-fleet", { type: "handed" });
        assert.equal(askedCalls.length, 2, "no background fetch while Ops is hidden");
        pageState.view = "dev";
        await opsStats.refresh();
        assert.equal(
          askedCalls.length,
          3,
          "dirty hidden event triggers immediate refresh when Ops is shown",
        );

        // 2. Choosing `7d` while `24h` figures were shown: never paints `"the last 7 days"` or a false
        //    `"The log goes back to … only"` clamping banner over the old `24h` figures while waiting
        holdNextResponse = true;
        opsStats.setWindow("7d");
        const scopeWhilePending = dom.el("stats-scope").textContent;
        const bodyWhilePending = dom
          .findAll(dom.el("stats-body"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.doesNotMatch(
          scopeWhilePending,
          /the last 7 days/,
          "must not name 7 days over unloaded/old 24h figures",
        );
        assert.doesNotMatch(
          bodyWhilePending,
          /The log goes back to/,
          "must not show false log-clamped banner from old 24h horizon",
        );
        assert.match(bodyWhilePending, /Loading statistics/);
        assert.equal(
          dom.findAll(dom.el("stats-body"), (n) => n.className === "stats-seat-row").length,
          0,
          "old 24h seat figures are cleared while 7d is loading",
        );

        holdNextResponse = false;
        const sevenDaysFrom = askedCalls[3]?.from ?? "";
        const finish7d: (res: unknown) => void = resolveHeld ?? (() => {});
        finish7d({ ok: true, result: makeStats(sevenDaysFrom, 77) });
        await Promise.resolve();
        await Promise.resolve();
        assert.match(dom.el("stats-scope").textContent, /the last 7 days/);
        const bodyAfter7d = dom
          .findAll(dom.el("stats-body"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.doesNotMatch(bodyAfter7d, /The log goes back to/);
        assert.ok(bodyAfter7d.includes("77"));

        // 3. Busy-line live refresh pause scales by window (`1h` < `24h` < `7d`)
        assert.ok(STATS_MAX_AGE_MS >= 30_000 && STATS_MAX_AGE_MS <= 120_000);
        assert.ok(
          STATS_LIVE_PAUSE_MS["1h"] < STATS_LIVE_PAUSE_MS["24h"] &&
            STATS_LIVE_PAUSE_MS["24h"] < STATS_LIVE_PAUSE_MS["7d"],
        );
        const beforeLiveBurst = askedCalls.length;
        opsStats.onRecord("my-fleet", { type: "accepted" });
        opsStats.onRecord("my-fleet", { type: "handed" });
        t.mock.timers.tick(STATS_LIVE_PAUSE_MS["7d"] - 100);
        assert.equal(
          askedCalls.length,
          beforeLiveBurst,
          "7d window waits full cooldown on busy line",
        );
        clockMs += STATS_LIVE_PAUSE_MS["7d"];
        t.mock.timers.tick(200);
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(
          askedCalls.length,
          beforeLiveBurst + 1,
          "coalesced 7d refresh fires once after pause",
        );
      } finally {
        dom.restore();
      }
    });

    it("renders Stats v2 dashboard charts, distinguishes 0 vs null, groups 7d by local midnight, computes open-time busy share, labels answered_partial, and falls back when older daemon rejects step_ms (#897)", async () => {
      // 1. step_ms granularity per window
      assert.equal(statsStepMsForWindow("1h"), 300_000);
      assert.equal(statsStepMsForWindow("24h"), 3_600_000);
      assert.equal(statsStepMsForWindow("7d"), 3_600_000);

      // 2. computeSeatBusyShare uses open time (turn + blocked + idle), never whole span, and "—" when openMs === 0
      const activeBusy = computeSeatBusyShare({
        turn_ms: 1_500_000,
        blocked_ms: 300_000,
        idle_ms: 1_800_000,
        closed_ms: 1_800_000,
        off_ms: 3_600_000,
        unknown_ms: 600_000,
      });
      assert.equal(activeBusy.pct, 50);
      assert.equal(activeBusy.label, "50%");

      const closedBusy = computeSeatBusyShare({
        turn_ms: 0,
        blocked_ms: 0,
        idle_ms: 0,
        closed_ms: 7_200_000,
        off_ms: 3_600_000,
        unknown_ms: 0,
      });
      assert.equal(closedBusy.pct, null);
      assert.equal(closedBusy.label, "—");

      // 3. Local-midnight daily aggregation (never UTC midnight): 22:00 & 23:00 on Day 1, 00:00 & 01:00 on Day 2, wholly-off Day 3
      const d1h22 = new Date(2026, 11, 27, 22, 0, 0, 0).getTime();
      const d1h23 = new Date(2026, 11, 27, 23, 0, 0, 0).getTime();
      const d2h00 = new Date(2026, 11, 28, 0, 0, 0, 0).getTime();
      const d2h01 = new Date(2026, 11, 28, 1, 0, 0, 0).getTime();
      const d3h09 = new Date(2026, 11, 29, 9, 0, 0, 0).getTime();
      const localBuckets = [
        {
          at: new Date(d1h22).toISOString(),
          atMs: d1h22,
          received: 5,
          sent: 3,
          not_delivered: 0,
          free: { n: 5, half: 1_500, most: null },
          turn: { n: 0, half: null, most: null },
          off_ms: 0,
          isPartialBoundary: false,
        },
        {
          at: new Date(d1h23).toISOString(),
          atMs: d1h23,
          received: 4,
          sent: 2,
          not_delivered: 1,
          free: { n: 4, half: 1_600, most: null },
          turn: { n: 0, half: null, most: null },
          off_ms: 0,
          isPartialBoundary: false,
        },
        {
          at: new Date(d2h00).toISOString(),
          atMs: d2h00,
          received: 2,
          sent: 1,
          not_delivered: 0,
          free: { n: 2, half: 1_550, most: null },
          turn: { n: 0, half: null, most: null },
          off_ms: 0,
          isPartialBoundary: false,
        },
        {
          at: new Date(d2h01).toISOString(),
          atMs: d2h01,
          received: null,
          sent: null,
          not_delivered: null,
          free: { n: 0, half: null, most: null },
          turn: { n: 0, half: null, most: null },
          off_ms: 3_600_000,
          isPartialBoundary: false,
        },
        {
          at: new Date(d3h09).toISOString(),
          atMs: d3h09,
          received: null,
          sent: null,
          not_delivered: null,
          free: { n: 0, half: null, most: null },
          turn: { n: 0, half: null, most: null },
          off_ms: 3_600_000,
          isPartialBoundary: false,
        },
      ];
      const byDay = aggregateBucketsByLocalDay(localBuckets, 3_600_000);
      assert.equal(byDay.length, 3);
      assert.equal(byDay[0]?.dayKey, "2026-12-27");
      assert.equal(byDay[0]?.received, 9);
      assert.equal(byDay[0]?.sent, 5);
      assert.equal(byDay[0]?.not_delivered, 1);
      assert.equal(byDay[1]?.dayKey, "2026-12-28");
      assert.equal(byDay[1]?.received, 2);
      assert.equal(byDay[1]?.unknownSteps, 1);
      assert.equal(byDay[2]?.dayKey, "2026-12-29");
      assert.equal(byDay[2]?.received, null, "wholly-off day must remain null, never 0");
      assert.equal(byDay[2]?.sent, null);

      // 4. Full v2 response renders KPI strip, Activity (0 vs null), Dual-Track Latency, Seat Time Breakdown, Sparklines, and answered_partial
      const v2Raw = {
        line: "team",
        from: "2026-12-28T07:00:00.000Z",
        to: "2026-12-28T13:00:00.000Z",
        gather_ms: 1_500,
        step_ms: 3_600_000,
        answered_partial: true,
        buckets: [
          {
            at: "2026-12-28T07:00:00.000Z",
            received: 12,
            sent: 9,
            not_delivered: 1,
            free: { n: 10, half: 1_600, most: 2_300 },
            turn: { n: 3, half: 42_000, most: null },
            off_ms: 0,
          },
          {
            at: "2026-12-28T08:00:00.000Z",
            received: 0,
            sent: 0,
            not_delivered: 0,
            free: { n: 0, half: null, most: null },
            turn: { n: 0, half: null, most: null },
            off_ms: 0,
          },
          {
            at: "2026-12-28T09:00:00.000Z",
            received: null,
            sent: null,
            not_delivered: null,
            free: { n: 0, half: null, most: null },
            turn: { n: 0, half: null, most: null },
            off_ms: 3_600_000,
          },
          {
            at: "2026-12-28T10:00:00.000Z",
            received: 6,
            sent: 5,
            not_delivered: 0,
            free: { n: 5, half: 1_700, most: null },
            turn: { n: 1, half: 36_000, most: null },
            off_ms: 1_200_000,
          },
          {
            at: "2026-12-28T11:00:00.000Z",
            received: 8,
            sent: 7,
            not_delivered: 0,
            free: { n: 8, half: 1_550, most: null },
            turn: { n: 0, half: null, most: null },
            off_ms: null,
          },
        ],
        seats: [
          {
            seat: "dev",
            received: 26,
            sent: 21,
            free: { n: 23, half: 1_600, most: 2_300 },
            turn: { n: 4, half: 40_000, most: null },
            otherwise: { not_open: 0, failed: 0, limited: 0 },
            urgent: 0,
            along: 0,
            unclear: 0,
            answered: { n: 12, half: 180_000, most: 420_000 },
            received_by: [12, 0, null, 6, 8],
            sent_by: [9, 0, null, 5, 7],
            spent: {
              turn_ms: 1_500_000,
              blocked_ms: 300_000,
              idle_ms: 1_800_000,
              closed_ms: 1_800_000,
              off_ms: 3_600_000,
              unknown_ms: 600_000,
            },
          },
          {
            seat: "dormant",
            received: 0,
            sent: 0,
            free: { n: 0, half: null, most: null },
            turn: { n: 0, half: null, most: null },
            otherwise: { not_open: 0, failed: 0, limited: 0 },
            urgent: 0,
            along: 0,
            unclear: 0,
            answered: { n: 0, half: null, most: null },
            received_by: [0, 0, null, 0, 0],
            sent_by: [0, 0, null, 0, 0],
            spent: {
              turn_ms: 0,
              blocked_ms: 0,
              idle_ms: 0,
              closed_ms: 7_200_000,
              off_ms: 3_600_000,
              unknown_ms: 0,
            },
          },
        ],
        pairs: [
          {
            from: { kind: "others", name: "leaked-peer" },
            to: { kind: "seat", name: "dev" },
            n: 10,
          },
        ],
        pairs_more: 0,
        not_delivered: { rejected: 1, expired: 0, dropped: 0, not_sent: 0, failed: 0 },
      };

      const v2 = normalizeLogStats(v2Raw);
      assert.ok(v2 !== null);
      assert.equal(v2.answered_partial, true);
      assert.equal(v2.buckets?.length, 5);
      assert.equal(v2.buckets?.[1]?.received, 0);
      assert.equal(v2.buckets?.[2]?.received, null);
      assert.equal(v2.buckets?.[4]?.off_ms, null);
      assert.equal(v2.pairs[0]?.from.name, null);

      const drawerSum = formatDrawerSeatStatsSummary(v2, "dev");
      assert.ok(drawerSum?.answeredText.includes("(partial)"));

      const dom = installFakeDom(["stats-panel", "stats-scope", "stats-windows", "stats-body"]);
      try {
        renderOpsStatsView(
          dom.doc as never,
          { bodyEl: dom.el("stats-body") as never, scopeEl: dom.el("stats-scope") as never },
          {
            windowId: "24h",
            line: "team",
            loading: false,
            unsupported: false,
            errorText: null,
            stats: v2,
          },
        );
        const body = dom.el("stats-body");
        const allNodes = dom.findAll(body, () => true);
        const allText = allNodes.map((n) => n.textContent).join(" ");

        // Strict CSP: zero inline styles anywhere inside rendered dashboard
        for (const node of allNodes) {
          assert.equal(
            Object.keys(node.style).length,
            0,
            `CSP violation: inline style set on ${node.tag}.${node.className}`,
          );
          assert.equal(node.getAttribute("style"), null);
        }

        // KPI strip & answered_partial called out beside Answered in
        assert.ok(allNodes.some((n) => n.className === "stats-kpi-grid"));
        assert.ok(allText.includes("partial"));
        assert.ok(allText.includes("more answers than are counted"));

        // Activity chart distinguishes `value`, `zero`, and `unknown` buckets
        const actSvg = allNodes.find((n) =>
          (n.getAttribute("class") ?? "").includes("stats-activity-svg"),
        );
        assert.ok(actSvg !== undefined);
        assert.ok(
          dom.findAll(actSvg, (n) => n.getAttribute("data-bucket-kind") === "value").length >= 1,
        );
        assert.equal(
          dom.findAll(actSvg, (n) => n.getAttribute("data-bucket-kind") === "zero").length,
          1,
          "explicit 0 bucket draws distinct zero marker",
        );
        assert.equal(
          dom.findAll(actSvg, (n) => n.getAttribute("data-bucket-kind") === "unknown").length,
          1,
          "null/off bucket draws distinct hatched unknown column",
        );

        // Dual-track latency SVG keeps While free and Waited for a turn separate
        const latSvg = allNodes.find((n) =>
          (n.getAttribute("class") ?? "").includes("stats-latency-svg"),
        );
        assert.ok(latSvg !== undefined);
        assert.ok(
          dom.findAll(latSvg, (n) =>
            (n.getAttribute("class") ?? "").includes("stats-lat-line is-free"),
          ).length >= 1,
        );
        assert.ok(
          dom.findAll(latSvg, (n) => (n.getAttribute("class") ?? "").includes("stats-gather-line"))
            .length === 1,
        );

        // Seat time breakdown (`spent`): dev = 50% busy of open time, dormant = "—" (not 0%), all 6 segments present
        const devSpent = allNodes.find((n) => n.getAttribute("data-stats-spent-seat") === "dev");
        const dormantSpent = allNodes.find(
          (n) => n.getAttribute("data-stats-spent-seat") === "dormant",
        );
        assert.ok(devSpent !== undefined);
        assert.ok(dormantSpent !== undefined);
        assert.equal(
          dom.findAll(devSpent, (n) => n.getAttribute("data-busy-share") === "50").length,
          1,
        );
        const dormantBusyEl = dom.findAll(
          dormantSpent,
          (n) => n.getAttribute("data-busy-share") === "",
        )[0];
        assert.equal(dormantBusyEl?.textContent, "—");
        for (const kind of ["turn", "blocked", "idle", "closed", "off", "unknown"]) {
          assert.ok(
            dom.findAll(devSpent, (n) => n.getAttribute("data-spent-kind") === kind).length === 1,
            `expected spent segment ${kind}`,
          );
        }
        assert.ok(allText.includes("cannot tell working from waiting for a person"));

        // Per-seat sparkline breaks across null gap into 2 separate polylines (never drops to 0)
        const devRow = allNodes.find((n) => n.getAttribute("data-stats-seat") === "dev");
        assert.ok(devRow !== undefined);
        const spark = dom.findAll(devRow, (n) =>
          (n.getAttribute("class") ?? "").includes("stats-spark-svg"),
        )[0];
        assert.ok(spark !== undefined);
        assert.equal(dom.findAll(spark, (n) => n.getAttribute("data-spark-gap") === "1").length, 1);
        assert.equal(
          dom.findAll(spark, (n) =>
            (n.getAttribute("class") ?? "").includes("stats-spark-line is-recv"),
          ).length,
          2,
          "sparkline must break into 2 runs around null gap instead of dropping to 0",
        );

        // Privacy boundary intact
        assert.ok(allText.includes("other people's seats"));
        assert.equal(allText.includes("leaked-peer"), false);

        // 5. Controller falls back cleanly when an older daemon rejects `step_ms` with `bad_request`
        const calls: Record<string, unknown>[] = [];
        const strictOldAsk = async (_op: string, params: Record<string, unknown> = {}) => {
          calls.push(params);
          if ("step_ms" in params) {
            return {
              ok: false,
              status: 400,
              error: { code: "bad_request", message: "unknown field step_ms" },
            };
          }
          return {
            ok: true,
            result: {
              line: "legacy",
              from: String(params["from"]),
              to: "2026-12-28T13:00:00.000Z",
              gather_ms: 1_500,
              seats: [
                {
                  seat: "dev",
                  received: 4,
                  sent: 3,
                  free: { n: 4, half: 1_500, most: null },
                  turn: { n: 0, half: null, most: null },
                  otherwise: { not_open: 0, failed: 0, limited: 0 },
                  urgent: 0,
                  along: 0,
                  unclear: 0,
                  answered: { n: 3, half: 120_000, most: null },
                },
              ],
              pairs: [],
              pairs_more: 0,
              not_delivered: { rejected: 0, expired: 0, dropped: 0, not_sent: 0, failed: 0 },
            },
          };
        };
        const opsCtrl = createOpsStatsController({
          doc: dom.doc as never,
          page: { line: "legacy", view: "dev", connected: true },
          el: (id) => dom.el(id) as never,
          ask: strictOldAsk as never,
          now: () => Date.parse("2026-12-28T13:00:00.000Z"),
        });
        await opsCtrl.refresh();
        assert.equal(
          calls.length,
          2,
          "first call sends step_ms, bad_request triggers retry without step_ms",
        );
        assert.equal(calls[0]?.["step_ms"], 3_600_000);
        assert.equal("step_ms" in (calls[1] ?? {}), false);
        assert.ok(
          dom
            .findAll(dom.el("stats-body"), () => true)
            .map((n) => n.textContent)
            .join(" ")
            .includes("@dev"),
        );

        // Subsequent window switch skips `step_ms` immediately (cached rejection)
        opsCtrl.setWindow("1h");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(calls.length, 3);
        assert.equal("step_ms" in (calls[2] ?? {}), false);
      } finally {
        dom.restore();
      }
    });

    it("round-trips real #1162 stepped statsOf() for Upgrade Day-1 (off_ms: null & 100% unknown_ms), away-step-with-counts, restart unknown_ms vs closed_ms, and answered_partial without step_ms (#897)", async (t) => {
      const w = await world(t);
      for (const s of ["fe", "ops", "shut", "fresh"]) await w.seat(s);
      const db = (w.store as unknown as { db: DatabaseSync }).db;
      const baseT = Date.parse("2026-12-28T08:00:00.000Z");
      const MIN = 60_000;
      const DAY = 24 * 60 * MIN;
      const at = (ms: number) => new Date(baseT + ms).toISOString();
      let seq = 0;

      const putEvent = (ms: number, type: string, more: Record<string, string | number>) => {
        const row = { ts: at(ms), type, ...more };
        const keys = Object.keys(row);
        db.prepare(
          `INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
        ).run(...(Object.values(row) as (string | number)[]));
      };
      const putLineEvent = (ms: number, type: string, more: Record<string, string | number>) =>
        putEvent(ms, type, { line: "team", ...more });
      const putState = (ms: number, seat: string, reason: string) =>
        putLineEvent(ms, "state", { seat, reason });
      const fromJson = (seat: string) =>
        JSON.stringify({ kind: "seat", name: seat, instance: "1.1" });
      const putSent = (
        by: string,
        to: string,
        [accepted, queued, handed]: [number, number | null, number | null],
        more: { gone?: boolean; reply_to?: string } = {},
      ) => {
        const id = `01STAT1162${String(++seq).padStart(16, "0")}`;
        const subject = `seat.${to}`;
        putLineEvent(accepted, "accepted", {
          message_id: id,
          subject,
          from_json: fromJson(by),
        });
        if (!more.gone) {
          db.prepare(
            `INSERT INTO messages (id, line, ts, subject, from_kind, from_name, origin, deliver, reply_to, refs, body)
             VALUES (?, 'team', ?, ?, 'seat', ?, 'session', 'now', ?, '[]', 'SECRET_BODY')`,
          ).run(id, at(accepted), subject, by, more.reply_to ?? null);
        }
        if (queued !== null) {
          db.prepare(
            `INSERT INTO deliveries (message_id, line, seat, sender, bytes, ceiling, stage, updated, queued_at)
             VALUES (?, 'team', ?, ?, 1, 'now', 'handed', ?, ?)`,
          ).run(id, to, `seat:${by}`, at(accepted), at(queued));
        }
        if (handed !== null) {
          putLineEvent(handed, "handed", {
            message_id: id,
            seat: to,
            subject,
            from_json: fromJson(by),
            mode: "now",
          });
        }
        return id;
      };

      const runStats = (step?: number) =>
        statsOf(
          {
            store: w.store,
            parties: () => ({ collaborators: [] }),
            self: () => null,
            seatNames: () => ["fe", "ops", "shut", "fresh"],
            gatherMs: 1_500,
            now: () => baseT + 60 * MIN,
          },
          "team",
          baseT,
          step,
        );

      // Seed real history BEFORE presence tracking starts (Upgrade Day-1):
      putState(-DAY, "fe", "working");
      putState(-DAY, "ops", "idle");
      putState(-DAY, "shut", "working");
      putLineEvent(5 * MIN, "exited", { seat: "shut" });
      const firstId = putSent("ops", "fe", [2 * MIN, 2 * MIN, 2 * MIN + 1_600]);
      putSent("fe", "ops", [6 * MIN, 6 * MIN, 6 * MIN + 1_550], { reply_to: firstId });

      // A. Upgrade Day-1: presence.since not yet recorded -> off_ms: null, spent 100% unknown_ms, real counts intact
      const day1Wire = await runStats(10 * MIN);
      assert.equal(
        day1Wire.buckets?.every((b) => b.off_ms === null),
        true,
      );
      assert.equal(day1Wire.buckets?.[0]?.received, 2);
      assert.equal(day1Wire.seats[0]?.spent?.unknown_ms, 60 * MIN);
      assert.equal(day1Wire.seats[0]?.spent?.idle_ms, 0);

      const day1Norm = normalizeLogStats(day1Wire);
      assert.ok(day1Norm !== null);
      const dom = installFakeDom(["stats-panel", "stats-scope", "stats-body"]);
      try {
        renderOpsStatsView(
          dom.doc as never,
          { bodyEl: dom.el("stats-body") as never, scopeEl: dom.el("stats-scope") as never },
          {
            windowId: "1h",
            line: "team",
            loading: false,
            unsupported: false,
            errorText: null,
            stats: day1Norm,
          },
        );
        const body = dom.el("stats-body");
        const nodes = dom.findAll(body, () => true);
        const text = nodes.map((n) => n.textContent).join(" ");
        for (const node of nodes) {
          assert.equal(Object.keys(node.style).length, 0);
          assert.equal(node.getAttribute("style"), null);
        }
        const actSvg = nodes.find((n) =>
          (n.getAttribute("class") ?? "").includes("stats-activity-svg"),
        );
        assert.ok(actSvg !== undefined);
        assert.equal(
          dom.findAll(actSvg, (n) => n.getAttribute("data-bucket-kind") === "unknown").length,
          0,
          "Upgrade Day-1 buckets with off_ms: null and real counts must never render as unknown hatch",
        );
        assert.ok(
          dom.findAll(actSvg, (n) => n.getAttribute("data-bucket-kind") === "value").length >= 1,
        );
        assert.ok(
          nodes.some((n) => n.getAttribute("data-stats-away-untracked") === "all"),
          "Activity chart notes that away periods were not recorded before this version ran",
        );
        assert.ok(
          nodes.some((n) => n.getAttribute("data-spent-state") === "all-unknown"),
          "100% unknown_ms Upgrade Day-1 shows calm honest notice instead of empty dashed rows",
        );
        assert.ok(text.includes("Seat state time was not recorded before this version ran"));
        assert.equal(text.includes("Not open during this span"), false);

        // B. Tracked runtime: away across [20m..40m], NO records in [20m..30m] (null counts) vs
        //    1 record just before leaving in [30m..40m] (off_ms === step_ms WITH numeric counts!),
        //    plus `process_started` at +45m (`fe` -> unknown_ms, `shut` stays closed_ms, `fresh` 100% unknown_ms).
        w.store.presence.write({ since: baseT - DAY, last: baseT });
        putEvent(40 * MIN, "away", { action: at(20 * MIN) });
        putSent("ops", "fe", [31 * MIN, 31 * MIN, 31 * MIN + 1_700]);
        putEvent(45 * MIN, "process_started", {});
        putState(50 * MIN, "ops", "idle");

        const trackedWire = await runStats(10 * MIN);
        // Bucket 2 ([20m..30m]): away whole step, no records -> counts are null
        assert.equal(trackedWire.buckets?.[2]?.off_ms, 10 * MIN);
        assert.equal(trackedWire.buckets?.[2]?.received, null);
        // Bucket 3 ([30m..40m]): away whole step, record arrived -> off_ms === step_ms AND numeric counts!
        assert.equal(trackedWire.buckets?.[3]?.off_ms, 10 * MIN);
        assert.equal(trackedWire.buckets?.[3]?.received, 1);

        const trackedNorm = normalizeLogStats(trackedWire);
        assert.ok(trackedNorm !== null);
        const b2 = trackedNorm.buckets?.[2];
        const b3 = trackedNorm.buckets?.[3];
        assert.ok(b2 !== undefined && b3 !== undefined);
        assert.equal(isUnknownStatsBucket(b2), true);
        assert.equal(
          isUnknownStatsBucket(b3),
          false,
          "must judge unknown strictly by counts being null, NOT off_ms === step_ms",
        );

        renderOpsStatsView(
          dom.doc as never,
          { bodyEl: dom.el("stats-body") as never, scopeEl: dom.el("stats-scope") as never },
          {
            windowId: "1h",
            line: "team",
            loading: false,
            unsupported: false,
            errorText: null,
            stats: trackedNorm,
          },
        );
        const trackedNodes = dom.findAll(body, () => true);
        const trackedText = trackedNodes.map((n) => n.textContent).join(" ");
        const trackedAct = trackedNodes.find((n) =>
          (n.getAttribute("class") ?? "").includes("stats-activity-svg"),
        );
        assert.ok(trackedAct !== undefined);
        assert.equal(
          dom.findAll(trackedAct, (n) => n.getAttribute("data-bucket-kind") === "unknown").length,
          1,
          "only the null-count away bucket renders as unknown hatch",
        );
        const awayWithCountsSlots = dom.findAll(
          trackedAct,
          (n) => n.getAttribute("data-away-with-counts") === "1",
        );
        assert.equal(awayWithCountsSlots.length, 1);
        assert.equal(awayWithCountsSlots[0]?.getAttribute("data-bucket-kind"), "value");

        // Seat time breakdown renders tracked rows, explains restart unknown_ms vs closed_ms, and gives honest tooltips
        assert.ok(trackedNodes.some((n) => n.getAttribute("data-spent-state") === "tracked"));
        assert.ok(
          trackedText.includes(
            "after batolin restarts until a seat's host reports state (seats with no session stay closed)",
          ),
        );
        const freshRow = trackedNodes.find(
          (n) => n.getAttribute("data-stats-spent-seat") === "fresh",
        );
        assert.ok(freshRow !== undefined);
        const freshBusy = dom.findAll(freshRow, (n) => n.getAttribute("data-busy-share") === "")[0];
        assert.equal(freshBusy?.textContent, "—");
        assert.match(freshBusy?.title ?? "", /^No open time recorded in this span/);

        // C. `answered_partial: true` WITHOUT `step_ms` (v1 / Drawer 24h path)
        putSent("ops", "fe", [52 * MIN, null, 52 * MIN + 1_600], { gone: true });
        const noStepWire = await runStats(undefined);
        assert.equal("step_ms" in noStepWire, false);
        assert.equal("buckets" in noStepWire, false);
        assert.equal(noStepWire.answered_partial, true);

        const noStepNorm = normalizeLogStats(noStepWire);
        assert.ok(noStepNorm !== null);
        assert.equal(noStepNorm.step_ms, null);
        assert.equal(noStepNorm.answered_partial, true);

        const drawerSum = formatDrawerSeatStatsSummary(noStepNorm, "fe");
        assert.ok(drawerSum !== null);
        assert.equal(drawerSum.answeredPartial, true);
        assert.ok(drawerSum.answeredText.includes("(partial)"));

        renderOpsStatsView(
          dom.doc as never,
          { bodyEl: dom.el("stats-body") as never, scopeEl: dom.el("stats-scope") as never },
          {
            windowId: "1h",
            line: "team",
            loading: false,
            unsupported: false,
            errorText: null,
            stats: noStepNorm,
          },
        );
        const noStepText = dom
          .findAll(body, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(noStepText.includes("partial"));
        assert.ok(noStepText.includes("more answers than are counted"));
      } finally {
        dom.restore();
      }
    });
  });
});
