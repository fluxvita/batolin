import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { SeatNow } from "../src/local/accounts.ts";
import { quoted as quotedOnTheCommandLine } from "../src/names.ts";
import { describeProblem } from "../src/protocol/description.ts";
import { uiAssets } from "../src/ui/assets.ts";
import {
  formatSeatAddressFirst,
  formatSeatHeading,
  isProtectedRebindSeat,
  seatDisplayInfo,
  validateDescriptionField,
} from "../src/ui/page/graph.js";
import { evictRemovedSeat, reconcileStatusObjects } from "../src/ui/page/model.js";
import { createSeatDrawerController } from "../src/ui/page/seat-drawer.js";
import {
  buildSeatAddParams,
  buildTerminalAddCommand,
  createSeatFormController,
  describeSeatRemovalImpact,
  mapSeatAddErrorField,
  splitDirectoryLabel,
} from "../src/ui/page/seat-form.js";
import {
  buildRebindParams,
  buildTerminalRebindCommand,
  createSeatRebindController,
  describeDisabledSessionReason,
  describeSeatRebindConsequences,
  describeWasSeat,
  normalizeSessionListResult,
  normalizeWasSeat,
} from "../src/ui/page/seat-rebind.js";
import { quoted } from "../src/ui/page/text.js";
import { nextTimelineSize, syncTimelineDockSize } from "../src/ui/page/timeline-rail.js";
import type { SeatChoices } from "../src/ui/seats.ts";
import { rebindParams } from "../src/ui/seats.ts";
import {
  EXPECTED_PAGE_SCRIPTS,
  type FakeEl,
  flush,
  installFakeDom,
  PAGE,
} from "./ui-page-harness.ts";

describe("0034 controllers: 0051 seat form, 0057 seat.describe & session rebind", () => {
  describe("0051 declare and remove seats from the page (#637)", () => {
    it("keeps all page scripts free of regex v flags", () => {
      for (const f of EXPECTED_PAGE_SCRIPTS) {
        const src = readFileSync(new URL(f, PAGE), "utf8");
        assert.equal(/\/[gimsuy]*v\b/.test(src), false, `${f} must not use regex v flag`);
      }
    });

    it("builds typed seat.add params, terminal commands, field errors, and removal impact", () => {
      const choices: SeatChoices = {
        hosts: [
          {
            host: "claude-code",
            accounts: [
              {
                config_dir: "/home/a/.claude",
                label: "work",
                allows_batolin: false,
                profiles: null,
              },
            ],
            permission_modes: ["manual"],
            mode_required: true,
            mode_default: "manual",
            options: {},
          },
          {
            host: "dsh",
            accounts: [
              {
                config_dir: "/home/a/.dsh",
                label: "dsh-acct",
                allows_batolin: null,
                profiles: ["batolin", "web"],
              },
            ],
            permission_modes: ["read-only"],
            mode_required: false,
            mode_default: null,
            options: { provider: ["deepseek"], model: ["deepseek-chat"] },
          },
        ],
        directories: ["/srv/app"],
      };

      const dshParams = buildSeatAddParams(
        {
          line: "ops",
          name: "qa",
          host: "dsh",
          cwd: "/srv/app",
          run: "manual",
          account: "/home/a/.dsh",
          permission_mode: "",
          provider: "deepseek",
          model: "deepseek-chat",
          profile: "web",
          prompt: "Verify tests",
        },
        choices.hosts[1] ?? null,
      );
      assert.deepEqual(dshParams, {
        line: "ops",
        name: "qa",
        host: "dsh",
        cwd: "/srv/app",
        run: "manual",
        account: "/home/a/.dsh",
        prompt: "Verify tests",
        options: { provider: "deepseek", model: "deepseek-chat" },
        argv: ["dsh", "--profile", "web"],
      });

      const defaultCmd = buildTerminalAddCommand({
        line: "ops",
        name: "qa",
        host: "claude-code",
        cwd: "/srv/my app",
        run: "on_message",
        account: "/home/a/.claude",
        permission_mode: "manual",
        provider: "",
        model: "",
        profile: "",
        prompt: "Check builds",
      });
      assert.equal(defaultCmd.command.includes("--run always"), false);
      assert.equal(/[<>]/.test(defaultCmd.command), false);
      assert.equal(defaultCmd.placeholderNote, null);
      assert.ok(defaultCmd.command.includes("--cwd '/srv/my app'"));
      assert.ok(defaultCmd.command.includes("--prompt 'Check builds'"));
      assert.equal(defaultCmd.promptNote, null);

      const optedCmd = buildTerminalAddCommand(
        {
          line: "ops",
          name: "qa",
          host: "claude-code",
          cwd: "/srv/my app",
          run: "on_message",
          account: "/home/a/.claude",
          permission_mode: "manual",
          provider: "",
          model: "",
          profile: "",
          prompt: "Line 1\nLine 2",
        },
        { runAlways: true, skipPrompts: true, customArgv: true },
      );
      assert.equal(/[<>]/.test(optedCmd.command), false);
      assert.ok(optedCmd.command.includes("batolin seat add ops:qa"));
      assert.ok(optedCmd.command.includes("--run always"));
      assert.ok(optedCmd.command.includes("--permission-mode MODE"));
      assert.ok(optedCmd.command.includes("--prompt -"));
      assert.ok(optedCmd.command.endsWith("-- COMMAND"));
      assert.equal(optedCmd.placeholderNote, "Replace MODE and COMMAND before you run it.");
      assert.ok(optedCmd.promptNote !== null);

      const emptyDraftCmd = buildTerminalAddCommand(
        {
          line: "default",
          name: "",
          host: "",
          cwd: "",
          run: "on_message",
          account: "",
          permission_mode: "",
          provider: "",
          model: "",
          profile: "",
          prompt: "",
        },
        {},
      );
      assert.equal(/[<>]/.test(emptyDraftCmd.command), false);
      assert.ok(emptyDraftCmd.command.includes("batolin seat add NAME --host HOST"));
      assert.equal(emptyDraftCmd.placeholderNote, "Replace NAME and HOST before you run it.");

      assert.equal(
        mapSeatAddErrorField({ code: "bad_request", message: "cwd must be a directory" }).field,
        "cwd",
      );
      assert.equal(
        mapSeatAddErrorField({ code: "not_allowed", message: "there is no dsh profile at /x" })
          .field,
        "profile",
      );
      assert.ok(
        mapSeatAddErrorField({
          code: "not_allowed",
          message: "there is no dsh profile at /x",
        }).message.includes("--dsh-seat-profile"),
      );

      const now: SeatNow = {
        running: "blocked",
        queued: 2,
        stays: false,
        session: { name: 'evil"session', comes_back: true },
        drops_at: null,
      };
      const impact = describeSeatRemovalImpact("ops", "qa", now);
      assert.ok(impact.some((x) => x.text.includes("batolin seat stop qa --line ops")));
      assert.ok(impact.some((x) => x.quotedName === quotedOnTheCommandLine('evil"session')));
      assert.ok(impact.some((x) => x.text.includes("2 undelivered messages")));

      const droppedImpact = describeSeatRemovalImpact("ops", "qa", {
        ...now,
        drops_at: Date.parse("2026-12-25T10:15:00Z"),
      });
      assert.ok(
        droppedImpact.some((x) => x.text.includes("Nothing is written to config.json")),
        "drops_at preview must state config.json is not changed",
      );
    });

    it("preserves form draft on close, blocks close while writing, opens new seat drawer, and handles file_changed & seat.remove", async () => {
      const dom = installFakeDom(["seat-form-sheet", "seat-form-backdrop"]);
      try {
        const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
        let addCalls = 0;
        let removeCalls = 0;
        const receipts: string[] = [];
        let createdSeat: string | null = null;
        let removed: string | null = null;
        const writeGate: { resolve?: (v: unknown) => void } = {};
        let deferWrite = false;
        const choices: SeatChoices = {
          hosts: [
            {
              host: "claude-code",
              accounts: [
                {
                  config_dir: "/home/a/.claude",
                  label: "work",
                  allows_batolin: false,
                  profiles: null,
                },
              ],
              permission_modes: ["manual"],
              mode_required: true,
              mode_default: "manual",
              options: {},
            },
          ],
          directories: ["/srv/app"],
        };
        const ctrl = createSeatFormController({
          page: { line: "default", lineOrder: ["default"] },
          ask: (async (op: string, params: Record<string, unknown> = {}) => {
            calls.push({ op, params });
            if (op === "seat.choices") return { ok: true, result: choices };
            if (op === "seat.add") {
              if (params["check"] === true) {
                addCalls += 1;
                return {
                  ok: true,
                  result: {
                    declaration: { name: params["name"], rev: addCalls },
                    sha256: `sha-${addCalls}`,
                  },
                };
              }
              if (params["sha256"] === "sha-1") {
                return { ok: false, status: 409, error: { code: "file_changed" } };
              }
              if (deferWrite) {
                return await new Promise((resolve) => {
                  writeGate.resolve = resolve;
                });
              }
              return { ok: true, result: { changed: true, sha256: params["sha256"] } };
            }
            if (op === "seat.remove") {
              if (params["check"] === true) {
                removeCalls += 1;
                return {
                  ok: true,
                  result: {
                    running: null,
                    queued: 1,
                    stays: false,
                    session: { name: "work session", comes_back: false },
                    drops_at: Date.parse("2026-12-25T10:15:00Z"),
                    sha256: `rm-sha-${removeCalls}`,
                  },
                };
              }
              return { ok: true, result: { changed: true, sha256: params["sha256"] } };
            }
            return { ok: true, result: {} };
          }) as never,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          copyText: () => {},
          showReceipt: (msg) => receipts.push(msg),
          onLinesChanged: () => {},
          onSeatCreated: (line, seat, run) => {
            createdSeat = `${line}:${seat}:${run}`;
          },
          onSeatRemoved: (line, seat) => {
            removed = `${line}:${seat}`;
          },
        });

        await ctrl.openNewSeatSheet({ line: "default" });
        const sheet = dom.el("seat-form-sheet");
        const nameInp = dom.findAll(sheet, (n) => n.id === "sf-name")[0];
        assert.ok(nameInp !== undefined);
        nameInp.value = "qa";
        nameInp.dispatch("input");

        // Closing without Cancel keeps draft on reopen
        ctrl.closeSeatFormSheet();
        await ctrl.openNewSeatSheet({ line: "default" });
        const restoredName = dom.findAll(sheet, (n) => n.id === "sf-name")[0];
        assert.equal(restoredName?.value, "qa");

        const form = dom.findAll(sheet, (n) => n.id === "seat-form")[0];
        assert.ok(form !== undefined);
        form.dispatch("submit");
        await new Promise((r) => setTimeout(r, 0));

        // First write hits file_changed -> automatically re-checks and shows sha-2
        const confirmBtn1 = dom.findAll(sheet, (n) => n.id === "sf-confirm-add-btn")[0];
        assert.ok(confirmBtn1 !== undefined);
        confirmBtn1.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));

        // Second write is deferred -> close is blocked while writing
        deferWrite = true;
        const confirmBtn2 = dom.findAll(sheet, (n) => n.id === "sf-confirm-add-btn")[0];
        assert.ok(confirmBtn2 !== undefined);
        confirmBtn2.dispatch("click");
        assert.equal(ctrl.isSeatFormWriting(), true);
        ctrl.closeSeatFormSheet();
        assert.equal(ctrl.isSeatFormOpen(), true, "sheet must not close while writing");
        writeGate.resolve?.({ ok: true, result: { changed: true, sha256: "sha-2" } });
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(ctrl.isSeatFormWriting(), false);
        assert.equal(ctrl.isSeatFormOpen(), false);
        assert.equal(createdSeat, "default:qa:on_message");
        assert.ok(receipts.includes("Added default:qa. It starts when a message arrives."));

        // Two-step removal preview quotes session name, explains drops_at, and sends sha256
        await ctrl.openRemoveSeatSheet("qa", "default");
        const rmText = dom
          .findAll(sheet, () => true)
          .map((n: { textContent: string }) => n.textContent)
          .join(" ");
        assert.ok(rmText.includes('"default:qa"'));
        assert.ok(rmText.includes('"work session"'));
        assert.ok(rmText.includes("Nothing is written to config.json"));
        const rmConfirm = dom.findAll(sheet, (n) => n.id === "sf-confirm-remove-btn")[0];
        assert.ok(rmConfirm !== undefined);
        rmConfirm.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(removed, "default:qa");
        assert.ok(
          calls.some((c) => c.op === "seat.remove" && c.params["sha256"] === "rm-sha-1"),
          "removal must pass back check sha256",
        );
      } finally {
        dom.restore();
      }
    });

    it("recovers cleanly after check and write refusals so a second try works immediately", async () => {
      const dom = installFakeDom(["seat-form-sheet", "seat-form-backdrop"]);
      try {
        let phase: "check_fail" | "write_fail" | "ok" = "check_fail";
        const choices: SeatChoices = {
          hosts: [
            {
              host: "claude-code",
              accounts: [
                {
                  config_dir: "/home/a/.claude",
                  label: "work",
                  allows_batolin: true,
                  profiles: null,
                },
              ],
              permission_modes: ["manual"],
              mode_required: true,
              mode_default: "manual",
              options: {},
            },
          ],
          directories: ["/srv/app"],
        };
        const ctrl = createSeatFormController({
          page: { line: "default", lineOrder: ["default"] },
          ask: (async (op: string, params: Record<string, unknown> = {}) => {
            if (op === "seat.choices") return { ok: true, result: choices };
            if (op === "seat.add") {
              if (params["check"] === true) {
                if (phase === "check_fail") {
                  phase = "write_fail";
                  return {
                    ok: false,
                    status: 400,
                    error: { code: "bad_request", message: "cwd must be a directory" },
                  };
                }
                return {
                  ok: true,
                  result: { declaration: { name: params["name"] }, sha256: "sha-retry" },
                };
              }
              if (phase === "write_fail") {
                phase = "ok";
                return {
                  ok: false,
                  status: 400,
                  error: { code: "bad_request", message: "cwd must be a directory" },
                };
              }
              return { ok: true, result: { changed: true, sha256: "sha-retry" } };
            }
            return { ok: true, result: {} };
          }) as never,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          copyText: () => {},
          showReceipt: () => {},
          onLinesChanged: () => {},
          onSeatRemoved: () => {},
        });

        await ctrl.openNewSeatSheet({ line: "default" });
        const sheet = dom.el("seat-form-sheet");
        const nameInp = dom.findAll(sheet, (n) => n.id === "sf-name")[0];
        const cwdInp = dom.findAll(sheet, (n) => n.id === "sf-cwd")[0];
        assert.ok(nameInp && cwdInp);
        nameInp.value = "qa";
        nameInp.dispatch("input");
        cwdInp.value = "/missing";
        cwdInp.dispatch("input");

        // 1. Check refusal: button re-enables immediately without closing or switching host
        dom.findAll(sheet, (n) => n.id === "seat-form")[0]?.dispatch("submit");
        await new Promise((r) => setTimeout(r, 0));
        const btnAfterCheckFail = dom.findAll(sheet, (n) => n.id === "sf-preview-btn")[0];
        assert.equal(btnAfterCheckFail?.disabled, false);
        assert.equal(btnAfterCheckFail?.textContent, "Next: look it over");
        assert.ok(
          dom
            .findAll(sheet, () => true)
            .map((n) => n.textContent)
            .join(" ")
            .includes("cwd must be a directory"),
        );

        // 2. Second try passes check, write fails -> button re-enables immediately
        dom.findAll(sheet, (n) => n.id === "seat-form")[0]?.dispatch("submit");
        await new Promise((r) => setTimeout(r, 0));
        dom.findAll(sheet, (n) => n.id === "sf-confirm-add-btn")[0]?.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(ctrl.isSeatFormWriting(), false);
        const btnAfterWriteFail = dom.findAll(sheet, (n) => n.id === "sf-preview-btn")[0];
        assert.equal(btnAfterWriteFail?.disabled, false);
        assert.equal(btnAfterWriteFail?.textContent, "Next: look it over");

        // 3. Third try succeeds and closes sheet
        dom.findAll(sheet, (n) => n.id === "seat-form")[0]?.dispatch("submit");
        await new Promise((r) => setTimeout(r, 0));
        dom.findAll(sheet, (n) => n.id === "sf-confirm-add-btn")[0]?.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(ctrl.isSeatFormOpen(), false);
      } finally {
        dom.restore();
      }
    });

    it("drops stale seat.choices, seat.add check, file_changed re-check, and slow write answers from earlier openings", async () => {
      const dom = installFakeDom(["seat-form-sheet", "seat-form-backdrop"]);
      try {
        const pendingChoices: Array<(v: unknown) => void> = [];
        const pendingAddCheck: Array<(v: unknown) => void> = [];
        const pendingWrite: Array<(v: unknown) => void> = [];
        let deferChoices = true;
        let deferAddCheck = false;
        let deferWrite = false;
        const choices: SeatChoices = {
          hosts: [
            {
              host: "claude-code",
              accounts: [
                {
                  config_dir: "/home/a/.claude",
                  label: "work",
                  allows_batolin: true,
                  profiles: null,
                },
              ],
              permission_modes: ["manual"],
              mode_required: true,
              mode_default: "manual",
              options: {},
            },
          ],
          directories: ["/srv/app"],
        };
        const ctrl = createSeatFormController({
          page: { line: "default", lineOrder: ["default"] },
          ask: (async (op: string, params: Record<string, unknown> = {}) => {
            if (op === "seat.choices") {
              if (deferChoices) {
                return await new Promise((resolve) => pendingChoices.push(resolve));
              }
              return { ok: true, result: choices };
            }
            if (op === "seat.add") {
              if (params["check"] === true) {
                if (deferAddCheck) {
                  return await new Promise((resolve) => pendingAddCheck.push(resolve));
                }
                return {
                  ok: true,
                  result: { declaration: { name: params["name"] }, sha256: "sha-new" },
                };
              }
              if (deferWrite) {
                return await new Promise((resolve) => pendingWrite.push(resolve));
              }
              return { ok: true, result: { changed: true, sha256: "sha-new" } };
            }
            if (op === "seat.remove") {
              return {
                ok: true,
                result: {
                  running: null,
                  queued: 0,
                  stays: false,
                  session: null,
                  drops_at: null,
                  sha256: "rm-sha-ok",
                },
              };
            }
            return { ok: true, result: {} };
          }) as never,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          copyText: () => {},
          showReceipt: () => {},
          onLinesChanged: () => {},
          onSeatRemoved: () => {},
        });
        const sheet = dom.el("seat-form-sheet");
        const sheetText = () =>
          dom
            .findAll(sheet, () => true)
            .map((n) => n.textContent)
            .join(" ");
        const flush = () => new Promise((r) => setTimeout(r, 0));

        // 1. Slow seat.choices must not overwrite a Remove sheet opened after closing
        const openChoicesProm = ctrl.openNewSeatSheet({ line: "default" });
        ctrl.closeSeatFormSheet();
        await ctrl.openRemoveSeatSheet("qa", "default");
        pendingChoices.shift()?.({ ok: true, result: choices });
        await openChoicesProm;
        assert.ok(sheetText().includes("Remove declared seat?"));
        assert.ok(dom.findAll(sheet, (n) => n.id === "sf-confirm-remove-btn").length === 1);

        // 2. Slow seat.add check must not overwrite a Remove sheet opened after closing
        ctrl.closeSeatFormSheet();
        deferChoices = false;
        await ctrl.openNewSeatSheet({ line: "default" });
        deferAddCheck = true;
        dom.findAll(sheet, (n) => n.id === "seat-form")[0]?.dispatch("submit");
        ctrl.closeSeatFormSheet();
        await ctrl.openRemoveSeatSheet("qa", "default");
        pendingAddCheck.shift()?.({
          ok: true,
          result: { declaration: { name: "stale" }, sha256: "sha-stale" },
        });
        await flush();
        assert.ok(sheetText().includes("Remove declared seat?"));
        assert.ok(dom.findAll(sheet, (n) => n.id === "sf-confirm-remove-btn").length === 1);
        assert.equal(dom.findAll(sheet, (n) => n.id === "sf-confirm-add-btn").length, 0);

        // 3. Slow write finishing after a forced close + new Remove sheet must not close the new sheet
        ctrl.closeSeatFormSheet();
        deferAddCheck = false;
        await ctrl.openNewSeatSheet({ line: "default" });
        dom.findAll(sheet, (n) => n.id === "seat-form")[0]?.dispatch("submit");
        await flush();
        deferWrite = true;
        dom.findAll(sheet, (n) => n.id === "sf-confirm-add-btn")[0]?.dispatch("click");
        ctrl.closeSeatFormSheet(false, { force: true });
        await ctrl.openRemoveSeatSheet("qa", "default");
        pendingWrite.shift()?.({ ok: true, result: { changed: true, sha256: "sha-new" } });
        await flush();
        assert.equal(ctrl.isSeatFormOpen(), true);
        assert.ok(sheetText().includes("Remove declared seat?"));
      } finally {
        dom.restore();
      }
    });

    it("hides Remove for remote and clearly undeclared seats, and explains not_found on the sheet", async () => {
      const ids = [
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
        "seat-form-sheet",
        "seat-form-backdrop",
      ];
      const dom = installFakeDom(ids);
      try {
        const objects = new Map<string, Record<string, unknown>>([
          ["declared", { seat: "declared", state: "idle", host: "claude-code", user: "alice" }],
          [
            "remote",
            {
              seat: "remote",
              state: "idle",
              host: "claude-code",
              user: "alice",
              device_name: "laptop",
            },
          ],
          [
            "adhoc",
            {
              seat: "adhoc",
              state: "idle",
              host: "claude-code",
              user: "alice",
              launcher: { code: "not_ours" },
            },
          ],
          [
            "dropping",
            {
              seat: "dropping",
              state: "idle",
              host: "claude-code",
              user: "alice",
              launcher: { code: "stop_when_idle" },
            },
          ],
        ]);
        const drawerCtrl = createSeatDrawerController({
          page: {
            line: "ops",
            localDevice: "mac",
            me: "alice",
            connected: false,
            status: { objects },
            allLines: new Map(),
            queueSeat: null,
            queueLine: null,
            queueTickets: { begin: () => 1, current: () => true },
            drawerTab: "overview",
            triageOpen: false,
            transcriptId: null,
            transcriptSeat: null,
            transcriptEntries: [],
            transcriptError: null,
            transcriptFilter: "chat",
          },
          el: dom.el as never,
          ask: (async () => ({ ok: true, result: [] })) as never,
          sendWs: () => false,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          draw: () => {},
          openRemoveSeatSheet: () => {},
        });
        const hasRemoveBtn = () =>
          dom.findAll(dom.el("drawer-actions"), (n) => n.id === "drawer-remove-seat-btn").length >
          0;
        drawerCtrl.openSeatDrawer("declared");
        assert.equal(hasRemoveBtn(), true);
        drawerCtrl.openSeatDrawer("dropping");
        assert.equal(hasRemoveBtn(), true);
        drawerCtrl.openSeatDrawer("remote");
        assert.equal(hasRemoveBtn(), false);
        drawerCtrl.openSeatDrawer("adhoc");
        assert.equal(hasRemoveBtn(), false);

        const formCtrl = createSeatFormController({
          page: { line: "ops", lineOrder: ["ops"] },
          ask: (async () => ({
            ok: false,
            status: 404,
            error: { code: "not_found", message: "ops:ghost is not declared in config.json" },
          })) as never,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          copyText: () => {},
          showReceipt: () => {},
          onLinesChanged: () => {},
          onSeatRemoved: () => {},
        });
        await formCtrl.openRemoveSeatSheet("ghost", "ops");
        assert.equal(formCtrl.isSeatFormOpen(), true);
        const text = dom
          .findAll(dom.el("seat-form-sheet"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(text.includes("Nothing to remove"));
        assert.ok(text.includes("ops:ghost is not declared in config.json"));
      } finally {
        dom.restore();
      }
    });

    it("surfaces errors mapped to unrendered host fields, uses defined CSS tokens on seat-form-sheet, and notes star hub on removal", async () => {
      const css = readFileSync(new URL("app.css", PAGE), "utf8");
      const sheetRule = /\.seat-form-sheet\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
      assert.ok(sheetRule.length > 0);
      assert.equal(sheetRule.includes("--bg-elevated"), false);
      assert.equal(sheetRule.includes("--r-xl"), false);
      assert.ok(sheetRule.includes("rgba(255, 255, 255, 0.96)"));
      assert.ok(sheetRule.includes("var(--r-lg)"));

      const dom = installFakeDom(["seat-form-sheet", "seat-form-backdrop"]);
      try {
        const choices: SeatChoices = {
          hosts: [
            {
              host: "claude-code",
              accounts: [
                {
                  config_dir: "/home/a/.claude",
                  label: "work",
                  allows_batolin: true,
                  profiles: null,
                },
              ],
              permission_modes: ["manual"],
              mode_required: true,
              mode_default: "manual",
              options: {},
            },
          ],
          directories: ["/srv/app"],
        };
        const ctrl = createSeatFormController({
          page: { line: "default", lineOrder: ["default"] },
          ask: (async (op: string, params: Record<string, unknown> = {}) => {
            if (op === "seat.choices") return { ok: true, result: choices };
            if (op === "seat.add" && params["check"] === true) {
              return {
                ok: false,
                status: 400,
                error: {
                  code: "bad_request",
                  message: "/tmp/provider-models does not exist",
                },
              };
            }
            if (op === "seat.remove" && params["check"] === true) {
              return {
                ok: true,
                result: {
                  running: null,
                  queued: 0,
                  stays: false,
                  session: null,
                  drops_at: null,
                  sha256: "rm-star-sha",
                },
              };
            }
            if (op === "rules.show") {
              return {
                ok: true,
                result: { rules: { star: { hub: "orch" } } },
              };
            }
            return { ok: true, result: {} };
          }) as never,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          copyText: () => {},
          showReceipt: () => {},
          onLinesChanged: () => {},
          onSeatRemoved: () => {},
        });

        await ctrl.openNewSeatSheet({ line: "default" });
        const sheet = dom.el("seat-form-sheet");
        dom.findAll(sheet, (n) => n.id === "seat-form")[0]?.dispatch("submit");
        await new Promise((r) => setTimeout(r, 0));
        const formErrText = dom
          .findAll(sheet, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(
          formErrText.includes("/tmp/provider-models does not exist"),
          "error mapped to dsh-only provider/model field must still render visibly on claude-code form",
        );

        ctrl.closeSeatFormSheet();
        await ctrl.openRemoveSeatSheet("orch", "default");
        const rmText = dom
          .findAll(sheet, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(
          rmText.includes(
            "It is the seat every other writes to on line default (star, in its rules).",
          ),
          `expected star hub notice in ${rmText}`,
        );

        // Per-line confirmation JSON block aligns { and } at indent-0 and indents nested prompt deeper
        let checkPhase = false;
        const alignCtrl = createSeatFormController({
          page: { line: "default", lineOrder: ["default"] },
          ask: (async (op: string) => {
            if (op === "seat.choices") return { ok: true, result: choices };
            if (op === "seat.add") {
              checkPhase = true;
              return {
                ok: true,
                result: {
                  declaration: {
                    line: "default",
                    name: "writer",
                    start: {
                      argv: ["claude"],
                      prompt:
                        "You are the writer seat. Run batolin guide, then handle every incoming brief carefully.",
                    },
                  },
                  sha256: "sha-align",
                },
              };
            }
            return { ok: true, result: {} };
          }) as never,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          copyText: () => {},
          showReceipt: () => {},
          onLinesChanged: () => {},
          onSeatRemoved: () => {},
        });
        await alignCtrl.openNewSeatSheet({ line: "default" });
        dom.findAll(sheet, (n) => n.id === "seat-form")[0]?.dispatch("submit");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(checkPhase, true);
        const jsonLines = dom.findAll(sheet, (n) => n.className.includes("seat-confirm-line"));
        assert.ok(jsonLines.length >= 6, "JSON declaration renders one element per line");
        assert.equal(jsonLines[0]?.textContent, "{");
        assert.ok(jsonLines[0]?.className.includes("seat-confirm-indent-0"));
        assert.equal(jsonLines[jsonLines.length - 1]?.textContent, "}");
        assert.ok(
          jsonLines[jsonLines.length - 1]?.className.includes("seat-confirm-indent-0"),
          "opening { and closing } share the exact indent-0 class",
        );
        const promptLine = jsonLines.find((n) => n.textContent.startsWith('"prompt":'));
        assert.ok(
          promptLine?.className.includes("seat-confirm-indent-4"),
          "nested prompt line uses indent-4 so wrapped continuation indents at 6ch (> 4ch key start)",
        );
      } finally {
        dom.restore();
      }
    });

    it("renders Working directory as a searchable Drafting-Line combobox across all saved directories and replaces native selects with custom pickers", async () => {
      assert.deepEqual(splitDirectoryLabel("/Users/admin/.gemini/scratch/batolin"), {
        name: "batolin",
        path: "/Users/admin/.gemini/scratch/batolin",
      });
      assert.deepEqual(splitDirectoryLabel("/Users/admin/"), {
        name: "admin",
        path: "/Users/admin/",
      });
      assert.deepEqual(splitDirectoryLabel("/"), { name: "/", path: "/" });
      assert.deepEqual(splitDirectoryLabel("C:\\work\\alpha\\"), {
        name: "alpha",
        path: "C:\\work\\alpha\\",
      });

      const dom = installFakeDom(["seat-form-sheet", "seat-form-backdrop"]);
      try {
        const docListeners = new Map<string, Set<(ev: Record<string, unknown>) => void>>();
        const docRec = dom.doc as unknown as Record<string, unknown>;
        docRec["addEventListener"] = (ev: string, fn: (e: Record<string, unknown>) => void) => {
          let s = docListeners.get(ev);
          if (s === undefined) {
            s = new Set();
            docListeners.set(ev, s);
          }
          s.add(fn);
        };
        docRec["removeEventListener"] = (ev: string, fn: (e: Record<string, unknown>) => void) => {
          docListeners.get(ev)?.delete(fn);
        };
        const pressDocKey = (key: string) => {
          let prevented = false;
          for (const fn of [...(docListeners.get("keydown") ?? [])]) {
            fn({
              key,
              preventDefault: () => {
                prevented = true;
              },
              stopPropagation: () => {},
              stopImmediatePropagation: () => {},
            });
          }
          return prevented;
        };

        const manyDirs = [
          "/work/app-old",
          ...Array.from({ length: 11 }, (_, i) => `/srv/workspaces/repo-${i + 2}`),
        ];
        const choices: SeatChoices = {
          hosts: [
            {
              host: "antigravity",
              accounts: [{ config_dir: null, label: null, allows_batolin: null, profiles: null }],
              permission_modes: [],
              mode_required: false,
              mode_default: null,
              options: {},
            },
            {
              host: "claude-code",
              accounts: [
                {
                  config_dir: "~/.claude",
                  label: null,
                  allows_batolin: true,
                  profiles: null,
                },
                {
                  config_dir: "/work/alt/.claude",
                  label: null,
                  allows_batolin: true,
                  profiles: null,
                },
                {
                  config_dir: "/home/a/.claude-work",
                  label: "work",
                  allows_batolin: true,
                  profiles: null,
                },
              ],
              permission_modes: ["manual", "plan"],
              mode_required: true,
              mode_default: "manual",
              options: {},
            },
          ],
          directories: manyDirs,
        };
        const ctrl = createSeatFormController({
          page: { line: "agentx", lineOrder: ["agentx", "batolin", "ops"] },
          ask: (async (op: string) => {
            if (op === "seat.choices") return { ok: true, result: choices };
            return { ok: true, result: {} };
          }) as never,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          copyText: () => {},
          showReceipt: () => {},
          onLinesChanged: () => {},
          onSeatRemoved: () => {},
        });

        await ctrl.openNewSeatSheet({ line: "agentx" });
        const sheet = dom.el("seat-form-sheet");

        // Zero inline directory chip wall; all 12 directories are reachable via the combobox dropdown.
        const textOf = (node: { children: unknown[]; textContent: string }) =>
          dom
            .findAll(node as never, () => true)
            .map((n) => n.textContent)
            .join(" ");
        assert.equal(dom.findAll(sheet, (n) => n.className.includes("sf-chip")).length, 0);
        assert.equal(dom.findAll(sheet, (n) => n.className.includes("sf-dir-chips")).length, 0);
        const cwdBtn = dom.findAll(sheet, (n) => n.id === "sf-cwd-btn")[0];
        assert.ok(cwdBtn !== undefined, "expected #sf-cwd-btn combobox trigger");
        assert.equal(textOf(cwdBtn).trim(), "12");

        // Native <select> controls are visually hidden (.sr-only-sel) and backed by custom triggers.
        for (const id of ["sf-host", "sf-account", "sf-run", "sf-permission-mode"]) {
          const sel = dom.findAll(sheet, (n) => n.id === id)[0];
          const btn = dom.findAll(sheet, (n) => n.id === `${id}-btn`)[0];
          assert.ok(sel?.className.includes("sr-only-sel"), `${id} must use .sr-only-sel`);
          assert.ok(
            btn?.className.includes("sf-select-btn"),
            `${id}-btn must render custom picker`,
          );
        }

        // Open directory dropdown: mounts on document.body and lists all 12 directories (no 6-item cap),
        // with NO row pre-highlighted before an arrow key or pointer selects one.
        const ddRoot = ((dom.doc as unknown as { body?: unknown }).body ?? sheet) as never;
        cwdBtn.dispatch("click");
        const dd = dom.findAll(ddRoot, (n) => n.attrs["data-sf-dropdown"] === "sf-cwd")[0];
        assert.ok(dd !== undefined, "directory dropdown should mount when triggered");
        const opts = dom.findAll(dd, (n) => n.className.includes("sf-dd-item"));
        assert.equal(opts.length, 12);
        assert.ok(opts[11] !== undefined && textOf(opts[11]).includes("repo-12"));
        assert.equal(
          dom.findAll(dd, (n) => n.className.includes("is-hi")).length,
          0,
          "opening a combobox list must highlight nothing until arrow key or pointer",
        );

        // Typing /work/app with /work/app-old in the open list leaves nothing highlighted,
        // and pressing Enter keeps /work/app rather than taking /work/app-old.
        const cwdInp = dom.findAll(sheet, (n) => n.id === "sf-cwd")[0];
        assert.ok(cwdInp !== undefined);
        cwdInp.value = "/work/app";
        cwdInp.dispatch("input");
        const appMatches = dom.findAll(dd, (n) => n.className.includes("sf-dd-item"));
        assert.equal(appMatches.length, 1);
        assert.equal(appMatches[0]?.dataset["value"], "/work/app-old");
        assert.equal(
          dom.findAll(dd, (n) => n.className.includes("is-hi")).length,
          0,
          "typing in combobox must not auto-highlight the first match",
        );
        const enterPrevented = pressDocKey("Enter");
        assert.equal(enterPrevented, false, "Enter without highlight must not swallow form Enter");
        assert.equal(cwdInp.value, "/work/app", "Enter must preserve typed /work/app");
        assert.equal(
          dom.findAll(ddRoot, (n) => n.attrs["data-sf-dropdown"] === "sf-cwd").length,
          0,
          "Enter closes the unhighlighted combobox dropdown cleanly",
        );

        // ArrowDown highlights the row so Enter picks /work/app-old; pointerenter also highlights,
        // and typing again clears the highlight.
        cwdBtn.dispatch("click");
        const dd2 = dom.findAll(ddRoot, (n) => n.attrs["data-sf-dropdown"] === "sf-cwd")[0];
        assert.ok(dd2 !== undefined);
        cwdInp.value = "/work/app";
        cwdInp.dispatch("input");
        const hoverRow = dom.findAll(dd2, (n) => n.className.includes("sf-dd-item"))[0];
        hoverRow?.dispatch("pointerenter");
        assert.equal(
          dom.findAll(dd2, (n) => n.classList.contains("is-hi") || n.className.includes("is-hi"))
            .length,
          1,
          "pointerenter highlights the hovered row",
        );
        cwdInp.value = "/work/app";
        cwdInp.dispatch("input");
        assert.equal(
          dom.findAll(dd2, (n) => n.classList.contains("is-hi") || n.className.includes("is-hi"))
            .length,
          0,
          "typing again clears any previous highlight",
        );
        pressDocKey("ArrowDown");
        assert.equal(
          dom.findAll(dd2, (n) => n.classList.contains("is-hi") || n.className.includes("is-hi"))
            .length,
          1,
          "ArrowDown highlights the first matching row",
        );
        assert.equal(pressDocKey("Enter"), true);
        assert.equal(cwdInp.value, "/work/app-old");

        // Line combobox likewise keeps typed prefix ("agent") on Enter when "agentx" is in the list.
        const lineBtn = dom.findAll(sheet, (n) => n.id === "sf-line-btn")[0];
        const lineInp = dom.findAll(sheet, (n) => n.id === "sf-line")[0];
        assert.ok(lineBtn !== undefined && lineInp !== undefined);
        lineBtn.dispatch("click");
        lineInp.value = "agent";
        lineInp.dispatch("input");
        pressDocKey("Enter");
        assert.equal(lineInp.value, "agent");

        // Live filtering + pointer click selects a directory and closes the dropdown.
        cwdBtn.dispatch("click");
        const dd3 = dom.findAll(ddRoot, (n) => n.attrs["data-sf-dropdown"] === "sf-cwd")[0];
        assert.ok(dd3 !== undefined);
        cwdInp.value = "repo-11";
        cwdInp.dispatch("input");
        const filtered = dom.findAll(dd3, (n) => n.className.includes("sf-dd-item"));
        assert.equal(filtered.length, 1);
        filtered[0]?.dispatch("click");
        assert.equal(cwdInp.value, "/srv/workspaces/repo-11");
        assert.equal(
          dom.findAll(ddRoot, (n) => n.attrs["data-sf-dropdown"] === "sf-cwd").length,
          0,
          "selecting a directory closes the dropdown",
        );

        // Switching to claude-code: unlabeled accounts show their full config_dir path when closed
        // so "~/.claude" and "/work/alt/.claude" never both collapse to ".claude".
        const hostSel = dom.findAll(sheet, (n) => n.id === "sf-host")[0];
        assert.ok(hostSel !== undefined);
        hostSel.value = "claude-code";
        hostSel.dispatch("change");
        let acctVal = dom.findAll(sheet, (n) => n.id === "sf-account-btn")[0];
        assert.ok(acctVal !== undefined);
        assert.equal(textOf(acctVal).trim(), "~/.claude");

        const acctSel = dom.findAll(sheet, (n) => n.id === "sf-account")[0];
        assert.ok(acctSel !== undefined);
        acctSel.value = "/work/alt/.claude";
        acctSel.dispatch("change");
        acctVal = dom.findAll(sheet, (n) => n.id === "sf-account-btn")[0];
        assert.ok(acctVal !== undefined);
        assert.equal(textOf(acctVal).trim(), "/work/alt/.claude");

        acctSel.value = "/home/a/.claude-work";
        acctSel.dispatch("change");
        acctVal = dom.findAll(sheet, (n) => n.id === "sf-account-btn")[0];
        assert.ok(acctVal !== undefined);
        assert.equal(textOf(acctVal).trim(), '"work"');

        // Picking a run mode via custom trigger updates the synced hidden <select> and terminal preview.
        const runBtn = dom.findAll(sheet, (n) => n.id === "sf-run-btn")[0];
        runBtn?.dispatch("click");
        const runDd = dom.findAll(ddRoot, (n) => n.attrs["data-sf-dropdown"] === "sf-run")[0];
        assert.ok(runDd !== undefined, "run mode dropdown should open");
        const manualOpt = dom
          .findAll(runDd, (n) => n.className.includes("sf-dd-item"))
          .find((n) => n.dataset["value"] === "manual");
        manualOpt?.dispatch("click");
        const runSel = dom.findAll(sheet, (n) => n.id === "sf-run")[0];
        assert.equal(runSel?.value, "manual");
        assert.ok(
          dom
            .findAll(sheet, (n) => n.id === "sf-term-cmd")[0]
            ?.textContent.includes("--run manual"),
        );

        ctrl.closeSeatFormSheet();
      } finally {
        dom.restore();
      }
    });

    it("collapses timeline-dock to a single header bar on click, switches height via visible Taller button, expands on filter, and hides #tl-body in CSS", () => {
      assert.equal(nextTimelineSize("normal", "toggle"), "compact");
      assert.equal(nextTimelineSize("expanded", "toggle"), "compact");
      assert.equal(nextTimelineSize("compact", "toggle"), "normal");
      assert.equal(nextTimelineSize("normal", "tall"), "expanded");
      assert.equal(nextTimelineSize("compact", "tall"), "expanded");
      assert.equal(nextTimelineSize("expanded", "tall"), "normal");
      assert.equal(nextTimelineSize("normal", "dblclick"), "expanded");
      assert.equal(nextTimelineSize("expanded", "dblclick"), "normal");
      assert.equal(nextTimelineSize("compact", "filter"), "normal");
      assert.equal(nextTimelineSize("expanded", "filter"), "expanded");

      const html = Buffer.from(uiAssets().get("")?.body ?? "").toString("utf8");
      assert.ok(html.includes('id="tl-toggle-tall"'));
      assert.ok(
        html.includes('id="timeline-dock" class="timeline-dock is-compact"'),
        "timeline-dock must start collapsed by default to maximize board viewport",
      );
      assert.ok(
        html.includes('id="tl-toggle-size"') &&
          html.includes('aria-expanded="false"') &&
          html.includes('<div id="tl-body" class="tl-body" hidden></div>'),
      );

      const css = readFileSync(new URL("app.css", PAGE), "utf8");
      const compactRule = /\.timeline-dock\.is-compact\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
      assert.ok(compactRule.includes("flex: 0 0 auto"));
      assert.ok(compactRule.includes("min-height: 0"));
      assert.ok(/\.timeline-dock\.is-compact\s+#tl-body\s*\{[^}]*display:\s*none/.test(css));
      const rowRule = /\.tl-row\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
      assert.ok(rowRule.includes("box-shadow: none"));

      const dom = installFakeDom(["timeline-dock", "tl-body", "tl-toggle-size", "tl-toggle-tall"]);
      try {
        const dock = dom.el("timeline-dock");
        const body = dom.el("tl-body");
        const btn = dom.el("tl-toggle-size");
        const tallBtn = dom.el("tl-toggle-tall");
        const icSlot = (
          globalThis as unknown as {
            document: { createElement: (t: string) => { className: string } };
          }
        ).document.createElement("span");
        icSlot.className = "btn-ic";
        (btn as unknown as { append: (n: unknown) => void }).append(icSlot);
        const tallSpan = (
          globalThis as unknown as {
            document: { createElement: (t: string) => { textContent: string } };
          }
        ).document.createElement("span");
        (tallBtn as unknown as { append: (n: unknown) => void }).append(tallSpan);

        syncTimelineDockSize(
          dom.doc as never,
          dock as never,
          body as never,
          btn as never,
          "compact",
          tallBtn as never,
        );
        assert.equal(dock.classList.contains("is-compact"), true);
        assert.equal(dock.classList.contains("is-expanded"), false);
        assert.equal(body.hidden, true);
        assert.equal(btn.attrs["aria-expanded"], "false");
        assert.equal(btn.title, "Expand timeline");
        assert.equal(tallBtn.attrs["aria-pressed"], "false");
        assert.equal(tallSpan.textContent, "Taller");

        syncTimelineDockSize(
          dom.doc as never,
          dock as never,
          body as never,
          btn as never,
          "expanded",
          tallBtn as never,
        );
        assert.equal(dock.classList.contains("is-compact"), false);
        assert.equal(dock.classList.contains("is-expanded"), true);
        assert.equal(body.hidden, false);
        assert.equal(tallBtn.attrs["aria-pressed"], "true");
        assert.equal(tallSpan.textContent, "Normal height");

        syncTimelineDockSize(
          dom.doc as never,
          dock as never,
          body as never,
          btn as never,
          "normal",
          tallBtn as never,
        );
        assert.equal(dock.classList.contains("is-compact"), false);
        assert.equal(dock.classList.contains("is-expanded"), false);
        assert.equal(body.hidden, false);
        assert.equal(btn.attrs["aria-expanded"], "true");
        assert.equal(btn.title, "Collapse timeline");
        assert.equal(tallBtn.attrs["aria-pressed"], "false");
        assert.equal(tallSpan.textContent, "Taller");
      } finally {
        dom.restore();
      }
    });

    it("evicts removed seats from allLines and active line snapshots when stays is false, and reconciles status.get snapshots", async () => {
      const dom = installFakeDom(["seat-form-sheet", "seat-form-backdrop"]);
      try {
        const lineObjects = new Map<string, Record<string, unknown>>([
          ["orch", { seat: "orch", state: "idle", instance: { pid: 1 } }],
          ["e2e-qa", { seat: "e2e-qa", state: "stopped", instance: null }],
        ]);
        const activeObjects = new Map<string, Record<string, unknown>>([
          ["orch", { seat: "orch", state: "idle", instance: { pid: 1 } }],
          ["e2e-qa", { seat: "e2e-qa", state: "stopped", instance: null }],
        ]);
        const pageState = {
          line: "my-fleet",
          lineOrder: ["my-fleet"],
          status: { objects: activeObjects },
          allLines: new Map([["my-fleet", { objects: lineObjects }]]),
        };
        let staysReply = false;
        const removedCalls: Array<{ line: string; seat: string; stays: boolean }> = [];
        const ctrl = createSeatFormController({
          page: pageState,
          ask: (async (op: string) => {
            if (op === "seat.remove") {
              return {
                ok: true,
                result: {
                  changed: true,
                  running: staysReply ? "working" : null,
                  queued: 0,
                  stays: staysReply,
                  session: null,
                  drops_at: null,
                  sha256: "rm-sha-evict",
                },
              };
            }
            return { ok: true, result: {} };
          }) as never,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          copyText: () => {},
          showReceipt: () => {},
          onLinesChanged: () => {},
          onSeatRemoved: (line, seat, stays = false) => {
            removedCalls.push({ line, seat, stays });
            evictRemovedSeat(pageState, line, seat, stays);
          },
        });

        // 1. stays === true keeps the live undeclared seat until status.get / status.follow updates it
        staysReply = true;
        await ctrl.openRemoveSeatSheet("e2e-qa", "my-fleet");
        dom
          .findAll(dom.el("seat-form-sheet"), (n) => n.id === "sf-confirm-remove-btn")[0]
          ?.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.deepEqual(removedCalls[0], { line: "my-fleet", seat: "e2e-qa", stays: true });
        assert.equal(lineObjects.has("e2e-qa"), true);
        assert.equal(activeObjects.has("e2e-qa"), true);

        // 2. stays === false evicts the removed seat from both allLines and active line objects immediately
        staysReply = false;
        await ctrl.openRemoveSeatSheet("e2e-qa", "my-fleet");
        dom
          .findAll(dom.el("seat-form-sheet"), (n) => n.id === "sf-confirm-remove-btn")[0]
          ?.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.deepEqual(removedCalls[1], { line: "my-fleet", seat: "e2e-qa", stays: false });
        assert.equal(lineObjects.has("e2e-qa"), false);
        assert.equal(activeObjects.has("e2e-qa"), false);
        assert.equal(lineObjects.has("orch"), true);

        // 3. reconcileStatusObjects drops stale seats absent from authoritative status.get results
        lineObjects.set("zombie", { seat: "zombie", state: "stopped", instance: null });
        reconcileStatusObjects(lineObjects, [
          { seat: "orch", state: "working", instance: { pid: 1 } },
        ]);
        assert.equal(lineObjects.has("zombie"), false);
        assert.equal(lineObjects.get("orch")?.["state"], "working");
      } finally {
        dom.restore();
      }
    });
  });

  it("ignores Declare seat and Remove clicks and disables pointer events while the sheet folds closed", async () => {
    const dom = installFakeDom(["seat-form-sheet", "seat-form-backdrop"]);
    const g = globalThis as Record<string, unknown>;
    const origRaf = g["requestAnimationFrame"];
    const origCancel = g["cancelAnimationFrame"];
    const origWin = g["window"];
    try {
      const timers = new Map<number, () => void>();
      let nextTimerId = 1;
      g["requestAnimationFrame"] = (cb: (ts: number) => void) => {
        cb(16);
        return 1;
      };
      g["cancelAnimationFrame"] = () => {};
      g["window"] = {
        matchMedia: () => ({ matches: false }),
        setTimeout: (fn: () => void) => {
          const id = nextTimerId++;
          timers.set(id, fn);
          return id;
        },
        clearTimeout: (id: number) => {
          timers.delete(id);
        },
      };

      const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
      const ctrl = createSeatFormController({
        page: { line: "default", lineOrder: ["default"] },
        ask: (async (op: string, params: Record<string, unknown> = {}) => {
          calls.push({ op, params });
          if (op === "seat.choices") {
            return {
              ok: true,
              result: {
                hosts: [
                  {
                    host: "codex",
                    accounts: [
                      {
                        config_dir: "/Users/test/.codex",
                        label: "work",
                        allows_batolin: true,
                        profiles: null,
                      },
                    ],
                    permission_modes: ["workspace-write"],
                    mode_required: false,
                    mode_default: null,
                    options: {},
                  },
                ],
                directories: ["/Users/test/repo"],
              },
            };
          }
          if (op === "seat.add" && params["check"] === true) {
            return {
              ok: true,
              result: {
                declaration: { line: "default", name: "dev", kind: "codex" },
                sha256: "sha-add-1",
              },
            };
          }
          if (op === "seat.remove" && params["check"] === true) {
            return {
              ok: true,
              result: {
                running: null,
                queued: 0,
                stays: false,
                session: null,
                drops_at: null,
                sha256: "sha-rm-1",
              },
            };
          }
          if (op === "rules.show") {
            return { ok: true, result: { rules: { version: 2, grants: [] } } };
          }
          return { ok: true, result: {} };
        }) as never,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        copyText: () => {},
        showReceipt: () => {},
        onLinesChanged: () => {},
        onSeatRemoved: () => {},
      });

      const sheet = dom.el("seat-form-sheet");
      const backdrop = dom.el("seat-form-backdrop");
      sheet.hidden = true;
      backdrop.hidden = true;

      // 1. New seat confirmation: close sheet, click "Declare seat" before 190ms hide completes.
      await ctrl.openNewSeatSheet({ line: "default" });
      const nameInp = dom.findAll(sheet, (n) => n.id === "sf-name")[0];
      assert.ok(nameInp !== undefined);
      nameInp.value = "dev";
      nameInp.dispatch("input");
      const form = dom.findAll(sheet, (n) => n.id === "seat-form")[0];
      assert.ok(form !== undefined);
      form.dispatch("submit");
      await new Promise((r) => setTimeout(r, 0));

      const addBtn = dom.findAll(sheet, (n) => n.id === "sf-confirm-add-btn")[0];
      assert.ok(addBtn !== undefined, "Declare seat button should be rendered");

      ctrl.closeSeatFormSheet();
      assert.equal(sheet.hidden, false, "sheet stays mounted while folding closed");
      assert.equal(sheet.classList.contains("is-closing"), true);
      assert.equal(backdrop.classList.contains("is-closing"), true);

      addBtn.dispatch("click");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(
        calls.filter((c) => c.op === "seat.add" && c.params["check"] !== true).length,
        0,
        "no seat.add write may go out after the sheet is closed",
      );

      for (const fn of [...timers.values()]) fn();
      timers.clear();
      assert.equal(sheet.hidden, true);
      assert.equal(sheet.classList.contains("is-closing"), false);
      assert.equal(sheet.children.length, 0);

      // 2. Remove seat confirmation: close sheet, click "Remove declaration" before 190ms hide completes.
      await ctrl.openRemoveSeatSheet("dev", "default");
      const rmBtn = dom.findAll(sheet, (n) => n.id === "sf-confirm-remove-btn")[0];
      assert.ok(rmBtn !== undefined, "Remove declaration button should be rendered");

      ctrl.closeSeatFormSheet();
      assert.equal(sheet.hidden, false, "remove sheet stays mounted while folding closed");
      assert.equal(sheet.classList.contains("is-closing"), true);

      rmBtn.dispatch("click");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(
        calls.filter((c) => c.op === "seat.remove" && c.params["check"] !== true).length,
        0,
        "no seat.remove write may go out after the sheet is closed",
      );

      for (const fn of [...timers.values()]) fn();
      timers.clear();
      assert.equal(sheet.hidden, true);
      assert.equal(sheet.classList.contains("is-closing"), false);
      assert.equal(sheet.children.length, 0);
    } finally {
      g["requestAnimationFrame"] = origRaf;
      g["cancelAnimationFrame"] = origCancel;
      g["window"] = origWin;
      dom.restore();
    }
  });

  describe("0057 seat name, description, and Change session (#736)", () => {
    it("matches protocol describeProblem validation without regex v flags and pairs @seat everywhere", () => {
      const samples: Array<["title" | "about", string]> = [
        ["title", "API Gateway"],
        ["title", "🙂👨‍👩‍👧‍👦 فارسی\u200cمتن\ufe0f"],
        ["title", ""],
        ["title", "   \u2800  "],
        ["title", "a".repeat(65)],
        ["title", "🔥".repeat(65)],
        ["title", "汉".repeat(86)],
        ["title", "line1\nline2"],
        ["title", "bad\u202eoverride"],
        ["title", "zero\u200bwidth"],
        ["about", "Handles HTTP routing, auth checks, and schema migrations."],
        ["about", "x".repeat(501)],
        ["about", "tab\there"],
      ];
      for (const [what, val] of samples) {
        const protoProb = describeProblem(what, val);
        const pageProb = validateDescriptionField(what, val);
        if (protoProb?.endsWith("is empty: null takes it away")) {
          assert.equal(pageProb, "Write something, or leave it empty to clear it.");
        } else {
          assert.equal(pageProb, protoProb, `mismatch on ${what}: ${JSON.stringify(val)}`);
        }
      }

      // Named seat shows quoted title + @seat across all devices, and escapes inner quotes via quoted()
      const namedRemote = {
        seat: "api",
        title: "Auth & Billing",
        title_by: "session",
        about: "Owns checkout webhooks.",
        about_by: "person",
        session_name: "local-chat-name",
        device_name: "build-box",
      };
      const remoteInfo = seatDisplayInfo(namedRemote, "api", "my-laptop");
      assert.equal(remoteInfo.kind, "title");
      assert.equal(remoteInfo.title, "Auth & Billing");
      assert.equal(remoteInfo.titleBy, "session");
      assert.equal(remoteInfo.about, "Owns checkout webhooks.");
      assert.equal(formatSeatHeading(namedRemote, "api", "my-laptop"), '"Auth & Billing" (@api)');
      assert.equal(
        formatSeatAddressFirst(namedRemote, "api", "my-laptop"),
        '@api "Auth & Billing"',
      );

      // Anti-spoofing: a session naming its seat `x" (@lead)` cannot spoof `@lead`
      const spoofSeat = { seat: "dev", title: 'x" (@lead)', title_by: "session" };
      assert.equal(formatSeatHeading(spoofSeat, "dev", "my-laptop"), '"x\\" (@lead)" (@dev)');
      assert.equal(formatSeatAddressFirst(spoofSeat, "dev", "my-laptop"), '@dev "x\\" (@lead)"');

      // Unnamed seat shows session_name marked as session ONLY on local device, never on remote device
      const unnamedSeat = {
        seat: "dev2",
        title: null,
        about: null,
        session_name: 'Fix "flaky" migration',
        device_name: "build-box",
      };
      assert.equal(
        formatSeatHeading(unnamedSeat, "dev2", "build-box"),
        '@dev2 · session "Fix \\"flaky\\" migration"',
      );
      assert.equal(
        formatSeatAddressFirst(unnamedSeat, "dev2", "build-box"),
        '@dev2 · session "Fix \\"flaky\\" migration"',
      );
      assert.equal(formatSeatHeading(unnamedSeat, "dev2", "my-laptop"), "@dev2");
      assert.equal(formatSeatAddressFirst(unnamedSeat, "dev2", "my-laptop"), "@dev2");

      // buildRebindParams passes seats.ts rebindParams strictly
      const params = buildRebindParams("solo-desk", "frontend", "sess-open-1", "inst-frontend");
      assert.deepEqual(rebindParams(params), {
        line: "solo-desk",
        seat: "frontend",
        session_id: "sess-open-1",
        expect_instance: "inst-frontend",
        limited: true,
      });
      assert.equal(
        buildTerminalRebindCommand("solo-desk", "lead"),
        "batolin seat rebind lead SESSION_ID --line solo-desk",
      );
      assert.deepEqual(
        isProtectedRebindSeat(
          { star: { hub: "lead" }, manage: [{ seat: "ops-mgr", start_stop: ["w1"] }] },
          "lead",
        ),
        { protected: true, reason: "hub" },
      );
      assert.deepEqual(
        isProtectedRebindSeat(
          { star: { hub: "lead" }, manage: [{ seat: "ops-mgr", start_stop: ["w1"] }] },
          "ops-mgr",
        ),
        { protected: true, reason: "manage" },
      );
      assert.deepEqual(isProtectedRebindSeat({ star: { hub: "lead" } }, "frontend"), {
        protected: false,
        reason: null,
      });
      assert.match(
        describeDisabledSessionReason(
          {
            host: "claude-code",
            session_id: "s1",
            session_name: "other",
            account_label: null,
            cwd: null,
            busy: false,
            seat: { line: "ops", seat: "qa" },
            why_not: "is_seat",
          },
          "solo-desk",
          "frontend",
        ),
        /Already seat ops:qa.*ask that session to leave its line first/,
      );
      const batolinConseq = describeSeatRebindConsequences("solo-desk", "docs", {
        instance: "inst-1",
        open: { argv: ["claude"], env: {} },
        session_name: "docs-auto",
        unconfirmed: 2,
      });
      assert.equal(batolinConseq.length, 3);
      assert.match(batolinConseq[0]?.text ?? "", /stops once its current turn is idle/);
      assert.match(
        batolinConseq[2]?.text ?? "",
        /2 currently unconfirmed.*It is not known whether that session read them, and they are not sent again\./,
      );

      // When open is null (Codex, dsh) and launcher is null, the page cannot tell whether batolin started it
      const openNullConseq = describeSeatRebindConsequences("solo-desk", "codex-worker", {
        instance: "inst-codex-1",
        open: null,
        launcher: null,
        session_name: "codex-run",
        unconfirmed: 0,
      });
      assert.equal(
        openNullConseq[0]?.text,
        "If batolin started the session that is there now, it stops once it is idle. If you opened it, it stays open and is no longer this seat.",
      );
      assert.equal(openNullConseq[0]?.quotedName, '"codex-run"');

      // When launcher explicitly marks not_ours, the page knows the person opened it
      const personConseq = describeSeatRebindConsequences("solo-desk", "docs", {
        instance: "inst-person-1",
        open: null,
        launcher: { code: "not_ours" },
      });
      assert.equal(
        personConseq[0]?.text,
        "The previous session stays open and is no longer seat solo-desk:docs.",
      );
    });

    it("edits seat.describe in drawer, shows remote read-only device note, and handles session.list / seat.rebind instance_changed reload", async () => {
      const dom = installFakeDom([
        "seat-drawer",
        "drawer-backdrop",
        "drawer-host-ic",
        "drawer-seat-name",
        "drawer-seat-state",
        "drawer-seat-sub",
        "drawer-actions",
        "drawer-describe-sec",
        "drawer-ephemeral-sec",
        "drawer-question-sec",
        "drawer-health-sec",
        "drawer-bg-sec",
        "drawer-steps-sec",
        "drawer-steps",
        "drawer-queue-cnt",
        "drawer-queue",
        "drawer-lost",
        "drawer-detail",
        "drawer-result-sec",
        "drawer-tx-badge",
        "drawer-tx-scope",
        "drawer-tx-broken",
        "drawer-tx-notice",
        "drawer-tx-list",
        "drawer-overview-pane",
        "drawer-transcript-pane",
        "drawer-tab-overview",
        "drawer-tab-transcript",
        "drawer-tab-slider",
        "drawer-compose-warn",
        "drawer-compose-perm-note",
        "drawer-sent-list",
        "drawer-compose-input",
        "drawer-compose-now-note",
        "drawer-compose-attach",
        "drawer-compose-turn",
        "drawer-compose-now",
        "drawer-compose-hint",
        "drawer-compose-send",
        "seat-rebind-backdrop",
        "seat-rebind-sheet",
      ]);
      try {
        const asks: Array<{ op: string; line?: string | null; params?: Record<string, unknown> }> =
          [];
        const frontendObj: Record<string, unknown> = {
          seat: "frontend",
          state: "idle",
          host: "claude-code",
          instance: "inst-v1",
          session_id: "sess-old",
          session_name: "Draft UI",
          title: "UI Workbench",
          title_by: "session",
          about: "Builds page components.",
          about_by: "session",
          device_name: "my-mac",
        };
        const remoteObj: Record<string, unknown> = {
          seat: "remote-worker",
          state: "working",
          host: "claude-code",
          instance: "inst-rem",
          title: " Linux Builder ",
          about: null,
          device_name: "linux-box",
        };
        const page: Record<string, unknown> = {
          connected: true,
          line: "solo-desk",
          localDevice: "my-mac",
          me: "alice",
          queueSeat: null,
          queueLine: null,
          drawerTab: "overview",
          transcriptFilter: "chat",
          transcripts: new Map(),
          sessionListSupported: null,
          rules: { version: 1, star: { hub: "lead" } },
          status: {
            objects: new Map<string, Record<string, unknown>>([
              ["frontend", frontendObj],
              ["remote-worker", remoteObj],
              // Another person's, as the local process gives it (#1100): no computer named.
              [
                "alice-desk",
                {
                  seat: "alice-desk",
                  state: "stopped",
                  host: null,
                  instance: "1.1",
                  title: null,
                  about: null,
                  device_name: null,
                  remote_reason: null,
                },
              ],
              [
                "lead",
                {
                  seat: "lead",
                  state: "idle",
                  host: "claude-code",
                  instance: "inst-lead",
                  device_name: "my-mac",
                },
              ],
            ]),
          },
          allLines: new Map(),
          queueTickets: {
            begin: () => 1,
            current: () => true,
          },
          cannotAnswerByLine: new Map(),
          rejectedMessages: new Map(),
          handedMessages: new Map(),
        };

        let failInstanceOnce = true;
        let failHostOffOnce = false;
        const ask = async (op: string, params?: Record<string, unknown>, line?: string | null) => {
          asks.push({ op, ...(line !== undefined ? { line } : {}), ...(params ? { params } : {}) });
          if (op === "session.list") {
            return {
              ok: true as const,
              result: {
                sessions: [
                  {
                    host: "claude-code",
                    session_id: "sess-new",
                    session_name: "Fresh session",
                    account_label: "work",
                    cwd: "/srv/app",
                    busy: false,
                    seat: null,
                    why_not: null,
                  },
                  {
                    host: "claude-code",
                    session_id: "sess-taken",
                    session_name: "Taken session",
                    account_label: "work",
                    cwd: "/srv/app",
                    busy: true,
                    seat: { line: "solo-desk", seat: "lead" },
                    why_not: "is_seat",
                  },
                ],
                more: 3,
              },
            };
          }
          if (op === "seat.describe") {
            if ("title" in (params ?? {})) {
              frontendObj["title"] = (params?.["title"] as string | null) ?? null;
              frontendObj["title_by"] = frontendObj["title"] === null ? null : "person";
            }
            if ("about" in (params ?? {})) {
              frontendObj["about"] = (params?.["about"] as string | null) ?? null;
              frontendObj["about_by"] = frontendObj["about"] === null ? null : "person";
            }
            return {
              ok: true as const,
              result: {
                title: (frontendObj["title"] as string | null) ?? null,
                about: (frontendObj["about"] as string | null) ?? null,
              },
            };
          }
          if (op === "rules.show") {
            return { ok: true as const, result: { rules: page["rules"] } };
          }
          if (op === "seat.rebind") {
            // Verify exact 4-key contract
            const checked = rebindParams(params ?? {});
            if (failHostOffOnce) {
              failHostOffOnce = false;
              return {
                ok: false as const,
                error: {
                  code: "not_allowed",
                  message:
                    "codex is not enabled: its conversations do not take seats (batolin account add --host codex)",
                },
              };
            }
            if (failInstanceOnce) {
              failInstanceOnce = false;
              frontendObj["instance"] = "inst-v2";
              return {
                ok: false as const,
                error: { code: "instance_changed", message: "instance changed" },
              };
            }
            assert.equal(checked.expect_instance, "inst-v2");
            frontendObj["instance"] = "inst-v3";
            frontendObj["session_id"] = checked.session_id;
            return { ok: true as const, result: {} };
          }
          if (op === "status.get") {
            return { ok: true as const, result: [frontendObj] };
          }
          if (op === "queue.list" || op === "log.query") {
            return { ok: true as const, result: [] };
          }
          return { ok: true as const, result: {} };
        };

        let drawerCtrl: ReturnType<typeof createSeatDrawerController>;
        const rebindCtrl = createSeatRebindController({
          page,
          ask: ask as never,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          copyText: () => {},
          showReceipt: () => {},
          onSeatRebound: () => {
            drawerCtrl.renderSeatDrawer();
          },
          draw: () => {
            drawerCtrl?.renderSeatDrawer();
          },
        });
        drawerCtrl = createSeatDrawerController({
          page,
          el: dom.el as never,
          ask: ask as never,
          sendWs: () => true,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          openRebindSeatSheet: (s, l) => void rebindCtrl.openRebindSeatSheet(s, l),
          draw: () => {},
        });

        await rebindCtrl.probeSupport();
        assert.equal(page["sessionListSupported"], true);

        // 1. Remote seat shows read-only note naming its computer and no Edit / Change session button
        drawerCtrl.openSeatDrawer("remote-worker");
        const remText = dom
          .findAll(dom.el("drawer-describe-sec"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(remText.includes('"linux-box"'), `expected remote computer name in: ${remText}`);
        assert.equal(
          dom.findAll(dom.el("drawer-describe-sec"), (n) => n.id === "drawer-describe-edit-btn")
            .length,
          0,
        );
        assert.equal(
          dom.findAll(dom.el("drawer-actions"), (n) => n.id === "drawer-rebind-seat-btn").length,
          0,
        );

        // Another person's: nothing that changes it, and not said to be on this computer (#1100)
        const offered = () =>
          ["drawer-actions", "drawer-describe-sec"]
            .flatMap((id) => dom.findAll(dom.el(id), (n) => n.type === "button"))
            .map((n) => n.children.at(-1)?.textContent ?? n.textContent);
        for (const [state, remote_reason] of [
          ["stopped", null],
          ["working", null],
          ["failed", null],
          ["unknown", "holder_offline"],
        ] as const) {
          const { objects } = page["status"] as { objects: Map<string, Record<string, unknown>> };
          objects.set("alice-desk", { ...objects.get("alice-desk"), state, remote_reason });
          drawerCtrl.openSeatDrawer("alice-desk");
          assert.deepEqual(offered(), [], state);
          assert.equal(
            dom.el("drawer-seat-sub").textContent,
            "solo-desk · unknown host · another computer",
          );
        }
        assert.ok(
          dom
            .findAll(dom.el("drawer-describe-sec"), () => true)
            .some((n) => n.textContent.includes("This seat is on another computer. Change")),
        );

        // 2. Local seat shows "written by session" attribution, edits via seat.describe, and offers Change session
        drawerCtrl.openSeatDrawer("frontend");
        assert.equal(dom.el("drawer-seat-name").textContent, '"UI Workbench" (@frontend)');
        // As the local process gives one of this computer: with neither of the two.
        const { device_name: _, ...own } = frontendObj;
        const objects = (page["status"] as { objects: Map<string, Record<string, unknown>> })
          .objects;
        for (const o of [own, frontendObj]) {
          objects.set("frontend", o);
          drawerCtrl.openSeatDrawer("frontend");
          assert.deepEqual(offered(), ["Enter", "Start", "Stop", "Change session", "Edit"]);
        }
        const initDescText = dom
          .findAll(dom.el("drawer-describe-sec"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(initDescText.includes("written by session"));

        const editBtn = dom.findAll(
          dom.el("drawer-describe-sec"),
          (n) => n.id === "drawer-describe-edit-btn",
        )[0];
        assert.ok(editBtn !== undefined);
        await editBtn.dispatch("click");
        const titleInp = dom.findAll(
          dom.el("drawer-describe-sec"),
          (n) => n.id === "drawer-describe-title",
        )[0];
        const aboutInp = dom.findAll(
          dom.el("drawer-describe-sec"),
          (n) => n.id === "drawer-describe-about",
        )[0];
        const formEl = dom.findAll(
          dom.el("drawer-describe-sec"),
          (n) => n.id === "drawer-describe-form",
        )[0];
        assert.ok(titleInp && aboutInp && formEl);
        // Blank whitespace-only input shows plain page wording instead of protocol language
        titleInp.value = "   ";
        await titleInp.dispatch("input");
        await formEl.dispatch("submit");
        await flush();
        const errAfterBlank = dom.findAll(
          dom.el("drawer-describe-sec"),
          (n) => n.id === "drawer-describe-error",
        )[0];
        assert.equal(errAfterBlank?.textContent, "Write something, or leave it empty to clear it.");
        assert.equal(
          asks.filter((a) => a.op === "seat.describe").length,
          0,
          "invalid blank field must not call seat.describe",
        );

        // Simulate concurrent session update to `about` while the edit form is open:
        // changing ONLY `title` must omit `about` from `seat.describe` so the session's new description is kept!
        frontendObj["about"] = "Updated concurrently by session.";
        frontendObj["about_by"] = "session";
        titleInp.value = "Page & Sheets";
        await titleInp.dispatch("input");
        await formEl.dispatch("submit");
        await flush();

        const descCalls = asks.filter((a) => a.op === "seat.describe");
        assert.equal(descCalls.length, 1);
        assert.deepEqual(descCalls[0]?.params, {
          seat: "frontend",
          title: "Page & Sheets",
        });
        assert.equal(dom.el("drawer-seat-name").textContent, '"Page & Sheets" (@frontend)');
        assert.equal(frontendObj["about"], "Updated concurrently by session.");
        assert.equal(frontendObj["about_by"], "session");

        // Saving without changing any field does not issue a redundant seat.describe call
        const editBtnAgain = dom.findAll(
          dom.el("drawer-describe-sec"),
          (n) => n.id === "drawer-describe-edit-btn",
        )[0];
        assert.ok(editBtnAgain !== undefined);
        await editBtnAgain.dispatch("click");
        const unchangedForm = dom.findAll(
          dom.el("drawer-describe-sec"),
          (n) => n.id === "drawer-describe-form",
        )[0];
        assert.ok(unchangedForm !== undefined);
        await unchangedForm.dispatch("submit");
        await flush();
        assert.equal(asks.filter((a) => a.op === "seat.describe").length, 1);

        // 3. Hub seat shows copyable terminal command instead of page rebind confirmation
        await rebindCtrl.openRebindSeatSheet("lead", "solo-desk");
        await flush();
        const hubSheetText = dom
          .findAll(dom.el("seat-rebind-sheet"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(
          hubSheetText.includes("batolin seat rebind lead SESSION_ID --line solo-desk"),
          `expected hub terminal command in: ${hubSheetText}`,
        );
        rebindCtrl.closeRebindSeatSheet();

        // 4. Normal seat rebind: shows disabled is_seat reason, 3 more sessions note, handles non-hub not_allowed without terminal command, handles instance_changed reload, then succeeds
        failHostOffOnce = true;
        await rebindCtrl.openRebindSeatSheet("frontend", "solo-desk");
        await flush();
        const pickText = dom
          .findAll(dom.el("seat-rebind-sheet"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(pickText.includes("Already seat solo-desk:lead — ask that session to leave"));
        assert.ok(pickText.includes("3 more open sessions are not shown"));

        const reviewBtn = dom.findAll(
          dom.el("seat-rebind-sheet"),
          (n) => n.id === "sr-review-rebind-btn",
        )[0];
        assert.ok(reviewBtn !== undefined);
        await reviewBtn.dispatch("click");
        const confirmStepText = dom
          .findAll(dom.el("seat-rebind-sheet"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(confirmStepText.includes("Seat:"));
        assert.ok(
          confirmStepText.includes(
            "It is not known whether that session read them, and they are not sent again.",
          ),
        );

        // Non-hub `not_allowed` (e.g. disabled host) shows error message without offering terminal command
        let confirmBtn = dom.findAll(
          dom.el("seat-rebind-sheet"),
          (n) => n.id === "sr-confirm-rebind-btn",
        )[0];
        assert.ok(confirmBtn !== undefined);
        await confirmBtn.dispatch("click");
        await flush();
        const hostOffText = dom
          .findAll(dom.el("seat-rebind-sheet"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(hostOffText.includes("codex is not enabled"));
        assert.equal(
          hostOffText.includes("batolin seat rebind"),
          false,
          "non-hub not_allowed must not show terminal rebind command",
        );

        confirmBtn = dom.findAll(
          dom.el("seat-rebind-sheet"),
          (n) => n.id === "sr-confirm-rebind-btn",
        )[0];
        assert.ok(confirmBtn !== undefined);
        // Next click triggers instance_changed -> reloads status.get & session.list without closing
        await confirmBtn.dispatch("click");
        await flush();
        assert.equal(rebindCtrl.isRebindSeatOpen(), true);
        const reloadText = dom
          .findAll(dom.el("seat-rebind-sheet"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(reloadText.includes("changed sessions while you were reviewing"));

        // Second click sends updated expect_instance "inst-v2" and succeeds
        confirmBtn = dom.findAll(
          dom.el("seat-rebind-sheet"),
          (n) => n.id === "sr-confirm-rebind-btn",
        )[0];
        assert.ok(confirmBtn !== undefined);
        await confirmBtn.dispatch("click");
        await flush();
        assert.equal(rebindCtrl.isRebindSeatOpen(), false);
        assert.equal(frontendObj["session_id"], "sess-new");
      } finally {
        dom.restore();
      }
    });
  });

  it("declares Codex and ACP seats with model options and warns that the host has no always-ask mode even when read-only is chosen", async () => {
    const dom = installFakeDom(["seat-form-sheet", "seat-form-backdrop"]);
    try {
      const codexChoice = {
        host: "codex",
        accounts: [
          {
            config_dir: "/Users/a/.codex",
            label: "codex-main",
            allows_batolin: null,
            profiles: null,
          },
        ],
        permission_modes: ["read-only"],
        mode_required: false,
        mode_default: null,
        options: { model: ["gpt-5-codex"] },
      };
      const params = buildSeatAddParams(
        {
          line: "default",
          name: "cx",
          host: "codex",
          cwd: "/srv/repo",
          run: "on_message",
          account: "/Users/a/.codex",
          permission_mode: "read-only",
          provider: "ignored-provider",
          model: "gpt-5-codex",
          profile: "ignored-profile",
          prompt: "",
        },
        codexChoice,
      );
      assert.deepEqual(params, {
        line: "default",
        name: "cx",
        host: "codex",
        cwd: "/srv/repo",
        run: "on_message",
        account: "/Users/a/.codex",
        permission_mode: "read-only",
        options: { model: "gpt-5-codex" },
      });
      const cmd = buildTerminalAddCommand(
        {
          line: "default",
          name: "cx",
          host: "codex",
          cwd: "/srv/repo",
          run: "on_message",
          account: "/Users/a/.codex",
          permission_mode: "read-only",
          provider: "ignored",
          model: "gpt-5-codex",
          profile: "ignored",
          prompt: "",
        },
        { hostChoice: codexChoice },
      );
      assert.ok(cmd.command.includes("--model gpt-5-codex"));
      assert.equal(cmd.command.includes("--provider"), false);
      assert.equal(cmd.command.includes("--profile"), false);

      let addCalls = 0;
      const ctrl = createSeatFormController({
        page: { line: "default", lineOrder: ["default"] },
        ask: (async (op: string, reqParams: Record<string, unknown> = {}) => {
          if (op === "seat.choices") {
            return { ok: true, result: { hosts: [codexChoice], directories: ["/srv/repo"] } };
          }
          if (op === "seat.add") {
            addCalls += 1;
            const declaration = {
              line: reqParams["line"],
              name: reqParams["name"],
              kind: reqParams["host"],
              start: {
                argv: ["codex"],
                cwd: reqParams["cwd"],
                ...(reqParams["permission_mode"]
                  ? { permission_mode: reqParams["permission_mode"] }
                  : {}),
              },
            };
            return {
              ok: true,
              result: {
                changed: reqParams["check"] !== true,
                declaration,
                sha256: "sha-codex",
              },
            };
          }
          return { ok: true, result: {} };
        }) as never,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        copyText: () => {},
        showReceipt: () => {},
        onLinesChanged: () => {},
        onSeatRemoved: () => {},
      });

      await ctrl.openNewSeatSheet({ line: "default" });
      const sheet = dom.el("seat-form-sheet");
      const sheetText = () =>
        dom
          .findAll(sheet, () => true)
          .map((n) => n.textContent)
          .join(" ");
      assert.ok(sheetText().includes("Codex runs only in a git repository."));
      assert.ok(sheetText().includes("no mode that asks you each time"));
      const modelInp = dom.findAll(sheet, (n) => n.id === "sf-model")[0];
      assert.equal(modelInp?.value, "gpt-5-codex");
      assert.equal(dom.findAll(sheet, (n) => n.id === "sf-profile").length, 0);

      // Even when "read-only" is explicitly chosen, confirmation still states the host has no always-ask mode
      const nameInp = dom.findAll(sheet, (n) => n.id === "sf-name")[0];
      const modeSel = dom.findAll(sheet, (n) => n.id === "sf-permission-mode")[0];
      assert.ok(nameInp !== undefined && modeSel !== undefined);
      nameInp.value = "cx-review";
      nameInp.dispatch("input");
      modeSel.value = "read-only";
      modeSel.dispatch("change");

      const form = dom.findAll(sheet, (n) => n.id === "seat-form")[0];
      form?.dispatch("submit");
      await new Promise((r) => setTimeout(r, 0));
      assert.ok(
        sheetText().includes(
          'This host has no mode that asks you each time; commands allowed in "read-only" run without asking.',
        ),
      );

      const confirmBtn = dom.findAll(sheet, (n) => n.id === "sf-confirm-add-btn")[0];
      confirmBtn?.dispatch("click");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(addCalls, 2);
    } finally {
      dom.restore();
    }
  });

  describe("was_seat in Change session (#878)", () => {
    it("normalizes optional was_seat and covers all 4 reasons × held states cleanly", () => {
      // Older local process without `was_seat` marks nothing
      assert.equal(normalizeWasSeat(undefined), null);
      assert.equal(normalizeWasSeat(null), null);
      assert.equal(normalizeWasSeat({ line: "BAD LINE", seat: "dev", reason: "left" }), null);
      assert.equal(normalizeWasSeat({ line: "team", seat: "dev", reason: "unknown" }), null);

      const parsed = normalizeSessionListResult({
        sessions: [
          {
            host: "claude-code",
            session_id: "s-plain",
            session_name: "Plain session",
            account_label: "work",
            cwd: "/srv/app",
            busy: false,
            seat: null,
            why_not: null,
          },
          {
            host: "claude-code",
            session_id: "s-left",
            session_name: "team:dev",
            account_label: "work",
            cwd: "/srv/app",
            busy: false,
            seat: null,
            why_not: null,
            was_seat: {
              line: "team",
              seat: "dev",
              reason: "left",
              at: "2026-12-26T10:00:00.000Z",
              held: false,
              waiting: 2,
            },
          },
          {
            host: "claude-code",
            session_id: "s-active-seat",
            session_name: "team:api",
            account_label: null,
            cwd: null,
            busy: true,
            seat: { line: "team", seat: "api" },
            why_not: "is_seat",
            was_seat: {
              line: "team",
              seat: "api",
              reason: "left",
              at: null,
              held: true,
            },
          },
        ],
        more: 0,
      });
      assert.equal(parsed.sessions[0]?.was_seat, null);
      assert.deepEqual(parsed.sessions[1]?.was_seat, {
        line: "team",
        seat: "dev",
        reason: "left",
        at: "2026-12-26T10:00:00.000Z",
        held: false,
        waiting: 2,
      });
      assert.equal(
        parsed.sessions[2]?.was_seat,
        null,
        "a session currently holding a seat never marks was_seat",
      );

      // 1. `left` + `!held` -> offers `give_seat`
      const leftFree = describeWasSeat({
        line: "team",
        seat: "dev",
        reason: "left",
        at: "2026-12-26T10:00:00.000Z",
        held: false,
        waiting: 1,
      });
      assert.match(leftFree.summary, /Was team:dev.*it left on 26 Dec.*no session holds team:dev/);
      assert.match(leftFree.summary, /1 message waits for it/);
      assert.deepEqual(leftFree.action, {
        kind: "give_seat",
        line: "team",
        seat: "dev",
        label: "Give team:dev to this session…",
      });

      // Disabled session (`canSelect: false`) omits `give_seat`
      const leftDisabled = describeWasSeat(
        {
          line: "team",
          seat: "dev",
          reason: "left",
          at: null,
          held: false,
          waiting: 0,
        },
        { canSelect: false },
      );
      assert.equal(leftDisabled.action, null);

      // 2. `rebound` & `superseded` + `!held` -> offers `give_seat` when seat still exists and is free
      for (const reason of ["rebound", "superseded"] as const) {
        const free = describeWasSeat({
          line: "team",
          seat: "worker",
          reason,
          at: null,
          held: false,
          waiting: 0,
        });
        assert.match(free.summary, /Was team:worker.*no session holds team:worker now/);
        assert.equal(free.action?.kind, "give_seat");
      }

      // 3. `unregistered` + `!held` -> explains the page cannot recreate seats of that kind & offers `join <line>:<seat>`
      const removed = describeWasSeat({
        line: "team",
        seat: "old-helper",
        reason: "unregistered",
        at: "2026-12-25T08:00:00.000Z",
        held: false,
        waiting: null,
      });
      assert.match(removed.summary, /Was team:old-helper.*the seat was removed on 25 Dec/);
      assert.deepEqual(removed.action, {
        kind: "copy_join",
        joinText: "join team:old-helper",
        guidance: "The page cannot recreate seats of that kind. Tell that session:",
      });

      // 4. All 4 reasons with `held: true` -> explicitly says another session holds the seat now
      for (const reason of ["left", "unregistered", "rebound", "superseded"] as const) {
        const held = describeWasSeat({
          line: "team",
          seat: "dev",
          reason,
          at: "2026-12-26T10:00:00.000Z",
          held: true,
          waiting: 0,
        });
        assert.deepEqual(held.action, {
          kind: "held",
          note: "Another session holds team:dev now.",
        });
      }
    });

    it("escapes untrusted session names with quoted(), copies join <line>:<seat>, and gives free seats back with confirmation", async () => {
      const dom = installFakeDom(["seat-rebind-sheet", "seat-rebind-backdrop"]);
      try {
        const frontendObj: Record<string, unknown> = {
          seat: "frontend",
          state: "idle",
          host: "claude-code",
          instance: "inst-fe-1",
        };
        const helperObj: Record<string, unknown> = {
          seat: "helper",
          state: "stopped",
          host: "claude-code",
          instance: null,
          launcher: { code: "not_declared" },
        };
        const page = {
          connected: true,
          line: "solo-desk",
          localDevice: "my-mac",
          sessionListSupported: true,
          rules: { version: 1, star: { hub: "lead" } },
          status: {
            objects: new Map<string, Record<string, unknown>>([["frontend", frontendObj]]),
          },
          allLines: new Map([
            [
              "team",
              {
                objects: new Map<string, Record<string, unknown>>([["helper", helperObj]]),
                rules: { version: 1, star: { hub: "lead" } },
              },
            ],
          ]),
        };

        const copied: string[] = [];
        const receipts: string[] = [];
        const reboundCalls: Array<{ line: string; seat: string }> = [];
        const rebindRequests: Array<{
          line: string | null | undefined;
          params: Record<string, unknown>;
        }> = [];
        const maliciousTitle = 'team:removed" <img src=x onerror=alert(1)>\u202e';

        const ask = async (
          op: string,
          params: Record<string, unknown> = {},
          line?: string | null,
        ) => {
          if (op === "session.list") {
            return {
              ok: true as const,
              result: {
                sessions: [
                  {
                    host: "claude-code",
                    session_id: "sess-plain",
                    session_name: "Normal open session",
                    account_label: "work",
                    cwd: "/srv/app",
                    busy: false,
                    seat: null,
                    why_not: null,
                  },
                  {
                    host: "claude-code",
                    session_id: "sess-left-helper",
                    session_name: "team:helper",
                    account_label: "work",
                    cwd: "/srv/team",
                    busy: false,
                    seat: null,
                    why_not: null,
                    was_seat: {
                      line: "team",
                      seat: "helper",
                      reason: "left",
                      at: "2026-12-26T09:00:00.000Z",
                      held: false,
                      waiting: 0,
                    },
                  },
                  {
                    host: "antigravity",
                    session_id: "sess-removed",
                    session_name: maliciousTitle,
                    account_label: null,
                    cwd: "/srv/docs",
                    busy: true,
                    seat: null,
                    why_not: null,
                    was_seat: {
                      line: "team",
                      seat: "removed",
                      reason: "unregistered",
                      at: "2026-12-26T08:00:00.000Z",
                      held: false,
                      waiting: null,
                    },
                  },
                  {
                    host: "claude-code",
                    session_id: "sess-held",
                    session_name: "solo-desk:frontend",
                    account_label: "work",
                    cwd: "/srv/app",
                    busy: false,
                    seat: null,
                    why_not: null,
                    was_seat: {
                      line: "solo-desk",
                      seat: "frontend",
                      reason: "rebound",
                      at: "2026-12-26T07:00:00.000Z",
                      held: true,
                      waiting: 0,
                    },
                  },
                  {
                    host: "claude-code",
                    session_id: "sess-left-hub",
                    session_name: "solo-desk:lead",
                    account_label: "work",
                    cwd: "/srv/app",
                    busy: false,
                    seat: null,
                    why_not: null,
                    was_seat: {
                      line: "solo-desk",
                      seat: "lead",
                      reason: "left",
                      at: null,
                      held: false,
                      waiting: 0,
                    },
                  },
                ],
                more: 0,
              },
            };
          }
          if (op === "rules.show") {
            return {
              ok: true as const,
              result: { rules: { version: 1, star: { hub: "lead" } } },
            };
          }
          if (op === "status.get") {
            return {
              ok: true as const,
              result: line === "team" ? [helperObj] : [frontendObj],
            };
          }
          if (op === "seat.rebind") {
            rebindRequests.push({ line, params });
            return { ok: true as const, result: {} };
          }
          return { ok: true as const, result: {} };
        };

        const ctrl = createSeatRebindController({
          page,
          ask: ask as never,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          copyText: (text) => copied.push(text),
          showReceipt: (msg) => receipts.push(msg),
          onSeatRebound: (line, seat) => {
            reboundCalls.push({ line, seat });
          },
          draw: () => {},
        });

        await ctrl.openRebindSeatSheet("frontend", "solo-desk");
        const sheet = dom.el("seat-rebind-sheet");
        const words = (n: FakeEl): string =>
          `${n.textContent}${n.children.map((c) => words(c as FakeEl)).join(" ")}`;

        // Plain session without was_seat marks nothing
        const plainRow = dom.findAll(
          sheet,
          (n) => n.getAttribute("data-session-id") === "sess-plain",
        )[0];
        assert.ok(plainRow);
        assert.equal(dom.findAll(plainRow, (n) => n.className.includes("sr-was-seat")).length, 0);

        // Malicious session title is quoted plain text with zero injected <img> elements
        assert.equal(dom.findAll(sheet, (n) => n.tag === "img").length, 0);
        const removedRow = dom.findAll(
          sheet,
          (n) => n.getAttribute("data-session-id") === "sess-removed",
        )[0];
        assert.ok(removedRow);
        const quotedTitleEl = dom.findAll(removedRow, (n) =>
          n.className.includes("sr-session-quoted"),
        )[0];
        assert.equal(quotedTitleEl?.textContent, quoted(maliciousTitle));

        // Copy button on unregistered seat copies "join team:removed" and shows receipt
        const copyJoinBtn = dom.findAll(
          removedRow,
          (n) => n.getAttribute("data-copy-was-join") === "join team:removed",
        )[0];
        assert.ok(copyJoinBtn);
        await copyJoinBtn.dispatch("click");
        assert.deepEqual(copied, ["join team:removed"]);
        assert.deepEqual(receipts, ['Copied "join team:removed".']);

        // Held seat shows clear note without a give-back button
        const heldRow = dom.findAll(
          sheet,
          (n) => n.getAttribute("data-session-id") === "sess-held",
        )[0];
        assert.ok(heldRow);
        assert.match(words(heldRow), /Another session holds solo-desk:frontend now\./);
        assert.equal(
          dom.findAll(heldRow, (n) => n.className.includes("sr-was-give-btn")).length,
          0,
        );

        // Protected hub seat via give-back shortcut shows terminal-only instruction with Back button
        const giveHubBtn = dom.findAll(
          sheet,
          (n) => n.getAttribute("data-give-was-seat") === "solo-desk:lead",
        )[0];
        assert.ok(giveHubBtn);
        await giveHubBtn.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.match(words(sheet), /batolin seat rebind lead SESSION_ID --line solo-desk/);
        const termBackBtn = dom.findAll(
          sheet,
          (n) => n.tag === "button" && n.textContent === "Back",
        )[0];
        assert.ok(termBackBtn);
        await termBackBtn.dispatch("click");

        // Free left seat (`team:helper`) opens confirmation for `team:helper` and rebinds with `expect_instance: null`
        const giveHelperBtn = dom.findAll(
          sheet,
          (n) => n.getAttribute("data-give-was-seat") === "team:helper",
        )[0];
        assert.ok(giveHelperBtn);
        await giveHelperBtn.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.match(words(sheet), /Change session for team:helper\?/);
        const confirmBtn = dom.findAll(sheet, (n) => n.id === "sr-confirm-rebind-btn")[0];
        assert.ok(confirmBtn);
        await confirmBtn.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.deepEqual(rebindRequests, [
          {
            line: "team",
            params: {
              line: "team",
              seat: "helper",
              session_id: "sess-left-helper",
              expect_instance: null,
            },
          },
        ]);
        assert.deepEqual(reboundCalls, [{ line: "team", seat: "helper" }]);
      } finally {
        dom.restore();
      }
    });
  });
});
