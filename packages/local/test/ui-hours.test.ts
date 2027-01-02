import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { localParts } from "../src/local/process.ts";
import { uiAssets } from "../src/ui/assets.ts";
import { CliBackend, connectorFor } from "../src/ui/backend.ts";
import { canDropQueueStage } from "../src/ui/page/capabilities.js";
import { queueRows, seatRow } from "../src/ui/page/model.js";
import { renderTerritoryCanvas } from "../src/ui/page/overview.js";
import { createSeatDrawerController } from "../src/ui/page/seat-drawer.js";
import {
  buildHoursNowPayload,
  buildHoursSetPayload,
  createHoursController,
  formatHoursHeaderState,
  formatHoursUntil,
  formatSeatClosedBanner,
  formatSeatClosedTooltip,
  HOURS_DAYS,
  isHoursUnsupportedError,
  isOvernightSpan,
  MAX_HOURS_SPANS,
  normalizeHoursView,
  parseLocalHoursSummary,
  parseSeatClosed,
  stillClosedSeatsAfterOpen,
  validateHoursSpans,
} from "../src/ui/page/work-hours.js";
import { UiServer } from "../src/ui/server.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, until } from "./helpers.ts";
import { ok } from "./world.ts";

assertNotRoot();

type FakeListener = (e: Record<string, unknown>) => unknown;

interface FakeEl {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  title: string;
  type: string;
  value: string;
  placeholder: string;
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  selected: boolean;
  tabIndex: number;
  scrollTop: number;
  dataset: Record<string, string>;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  readonly childNodes: FakeEl[];
  parentNode: FakeEl | null;
  listeners: Record<string, FakeListener[]>;
  classList: {
    set: Set<string>;
    add: (...cs: string[]) => void;
    remove: (...cs: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  append: (...ns: FakeEl[]) => void;
  appendChild: (n: FakeEl) => FakeEl;
  remove: () => void;
  replaceChildren: (...ns: FakeEl[]) => void;
  addEventListener: (ev: string, fn: FakeListener) => void;
  getAttribute: (k: string) => string | null;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  contains: (other: FakeEl | null) => boolean;
  focus: () => void;
  scrollIntoView: () => void;
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
}

function installFakeDom(ids: string[]) {
  const byId = new Map<string, FakeEl>();
  let activeEl: FakeEl | null = null;

  const matchesSel = (node: FakeEl, sel: string): boolean => {
    if (sel.startsWith("#")) return node.id === sel.slice(1);
    if (sel.startsWith(".")) return node.className.split(/\s+/).includes(sel.slice(1));
    const attrEq = /^\[([^=\]]+)="([^"]*)"\]$/.exec(sel);
    if (attrEq !== null) return node.getAttribute(attrEq[1] ?? "") === (attrEq[2] ?? "");
    const attrHas = /^\[([^=\]]+)\]$/.exec(sel);
    if (attrHas !== null) return node.getAttribute(attrHas[1] ?? "") !== null;
    return node.tag.toLowerCase() === sel.toLowerCase();
  };

  const makeEl = (tag: string, id = ""): FakeEl => {
    const set = new Set<string>();
    const syncClass = () => {
      node.className = [...set].join(" ");
    };
    const node: FakeEl = {
      tag,
      id,
      className: "",
      textContent: "",
      get title() {
        return node.attrs["title"] ?? "";
      },
      set title(v: string) {
        node.attrs["title"] = v;
      },
      type: "",
      value: "",
      placeholder: "",
      hidden: false,
      disabled: false,
      checked: false,
      selected: false,
      tabIndex: 0,
      scrollTop: 0,
      dataset: {},
      style: {},
      attrs: {},
      children: [],
      get childNodes() {
        return node.children;
      },
      parentNode: null,
      listeners: {},
      classList: {
        set,
        add: (...cs) => {
          for (const c of cs) set.add(c);
          syncClass();
        },
        remove: (...cs) => {
          for (const c of cs) set.delete(c);
          syncClass();
        },
        contains: (c) => set.has(c) || node.className.split(/\s+/).includes(c),
        toggle: (c, force) => {
          const on = force === undefined ? !set.has(c) : force;
          if (on) set.add(c);
          else set.delete(c);
          syncClass();
        },
      },
      append: (...ns) => {
        for (const n of ns) {
          n.remove();
          n.parentNode = node;
          node.children.push(n);
        }
      },
      appendChild: (n) => {
        n.remove();
        n.parentNode = node;
        node.children.push(n);
        return n;
      },
      remove: () => {
        if (node.parentNode === null) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      replaceChildren: (...ns) => {
        for (const prev of node.children) prev.parentNode = null;
        node.children = [];
        for (const n of ns) {
          n.remove();
          n.parentNode = node;
          node.children.push(n);
        }
      },
      addEventListener: (ev, fn) => {
        const list = node.listeners[ev] ?? [];
        list.push(fn);
        node.listeners[ev] = list;
      },
      getAttribute: (k) => {
        if (k === "id") return node.id || null;
        if (k === "class") return node.className || null;
        return node.attrs[k] ?? null;
      },
      setAttribute: (k, v) => {
        if (k === "id") {
          node.id = v;
          byId.set(v, node);
        } else if (k === "class") {
          node.className = v;
          set.clear();
          for (const c of v.split(/\s+/).filter(Boolean)) set.add(c);
        } else {
          node.attrs[k] = v;
        }
      },
      removeAttribute: (k) => {
        delete node.attrs[k];
      },
      contains: (other) => {
        let cur = other;
        while (cur !== null) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      focus: () => {
        activeEl = node;
      },
      scrollIntoView: () => {},
      querySelector: (sel) => node.querySelectorAll(sel)[0] ?? null,
      querySelectorAll: (sel) => {
        const out: FakeEl[] = [];
        const walk = (cur: FakeEl) => {
          for (const ch of cur.children) {
            if (matchesSel(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
    };
    if (id !== "") byId.set(id, node);
    return node;
  };

  const findAll = (root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl[] => {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      if (pred(n)) out.push(n);
      for (const ch of n.children) walk(ch);
    };
    walk(root);
    return out;
  };

  const textOf = (root: FakeEl): string => {
    const parts: string[] = [];
    const walk = (n: FakeEl) => {
      if (n.textContent) parts.push(n.textContent);
      for (const ch of n.children) walk(ch);
    };
    walk(root);
    return parts.join(" ");
  };

  const root = makeEl("body");
  for (const id of ids) {
    const n = makeEl("div", id);
    root.append(n);
  }

  const prevDoc = (globalThis as Record<string, unknown>)["document"];
  const prevHtmlEl = (globalThis as Record<string, unknown>)["HTMLElement"];
  const doc = {
    body: root,
    get activeElement() {
      return activeEl;
    },
    getElementById: (id: string) => {
      const existing = byId.get(id);
      if (existing !== undefined) return existing;
      const found = findAll(root, (n) => n.id === id)[0] ?? null;
      if (found !== null) byId.set(id, found);
      return found;
    },
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (txt: string) => {
      const n = makeEl("#text");
      n.textContent = txt;
      return n;
    },
  };
  (globalThis as Record<string, unknown>)["document"] = doc;
  if (prevHtmlEl === undefined) {
    (globalThis as Record<string, unknown>)["HTMLElement"] = class FakeHTMLElement {};
  }

  return {
    root,
    activeElement: () => activeEl,
    el: (id: string) => {
      const found = doc.getElementById(id);
      if (found === null) throw new Error(`missing fake element #${id}`);
      return found;
    },
    findAll,
    textOf,
    restore: () => {
      (globalThis as Record<string, unknown>)["document"] = prevDoc;
      if (prevHtmlEl === undefined) {
        delete (globalThis as Record<string, unknown>)["HTMLElement"];
      } else {
        (globalThis as Record<string, unknown>)["HTMLElement"] = prevHtmlEl;
      }
    },
  };
}

describe("batolin ui: Hours without work (Decision 0061, #1151 & #1195)", () => {
  it("bundles work-hours.js and required DOM hooks in uiAssets()", () => {
    const assets = uiAssets();
    assert.ok(assets.has("work-hours.js"));
    const html = assets.get("")?.body.toString("utf8") ?? "";
    assert.ok(html.includes('id="hours-btn"'));
    assert.ok(html.includes('id="hours-popover"'));
    assert.ok(html.includes('id="ops-hours-panel"'));
    assert.ok(html.includes('id="drawer-closed-sec"'));
  });

  it("parses summaries, detects overnight spans, validates spans, and builds incremental payloads", () => {
    assert.equal(parseLocalHoursSummary(undefined), null);
    assert.equal(parseLocalHoursSummary(null), null);
    assert.deepEqual(
      parseLocalHoursSummary({
        closed: true,
        until: "2026-12-30T08:00:00.000Z",
        why: "spans",
        rev: 4,
      }),
      {
        closed: true,
        until: "2026-12-30T08:00:00.000Z",
        why: "spans",
        rev: 4,
      },
    );

    assert.equal(isOvernightSpan("22:00", "08:00"), true);
    assert.equal(isOvernightSpan("09:00", "17:00"), false);
    assert.equal(isOvernightSpan("12:00", "12:00"), false);

    assert.equal(validateHoursSpans([{ days: ["mon", "tue"], from: "22:00", to: "08:00" }]), null);
    assert.ok(validateHoursSpans([{ days: [], from: "22:00", to: "08:00" }]) !== null);
    assert.ok(validateHoursSpans([{ days: ["mon"], from: "08:00", to: "08:00" }]) !== null);

    // Single-flag incremental payloads preserve omitted fields on backend
    assert.deepEqual(buildHoursSetPayload({ own_seats: true }), { own_seats: true });
    assert.deepEqual(buildHoursSetPayload({ sources: true }), { sources: true });
    assert.deepEqual(buildHoursSetPayload({ tell_others: true }), { tell_others: true });
    assert.deepEqual(buildHoursSetPayload({ spans: [] }), { spans: [] });

    // Per-seat override payload sends ONLY { line, seat, spans } and never booleans
    assert.deepEqual(
      buildHoursSetPayload({
        line: "my-fleet",
        seat: "dsh-qa",
        spans: [{ days: ["fri", "mon"], from: "22:00", to: "08:00" }],
        own_seats: true,
        sources: true,
        tell_others: true,
      }),
      {
        line: "my-fleet",
        seat: "dsh-qa",
        spans: [{ days: ["mon", "fri"], from: "22:00", to: "08:00" }],
      },
    );

    // hours.now normal never sends until
    assert.deepEqual(buildHoursNowPayload("normal", "2026-12-30T10:00:00.000Z"), {
      state: "normal",
    });
    assert.deepEqual(buildHoursNowPayload("closed", "2026-12-30T10:00:00.000Z"), {
      state: "closed",
      until: "2026-12-30T10:00:00.000Z",
    });
    assert.deepEqual(buildHoursNowPayload("open", null), { state: "open" });
  });

  it("formats honest closed notices for foreign until:null and own seats, plus header pill states", () => {
    const nowMs = new Date(2026, 11, 30, 10, 0, 0).getTime();
    const sameDayIso = new Date(2026, 11, 30, 18, 30, 0).toISOString();
    assert.equal(formatHoursUntil(sameDayIso, nowMs), "18:30");

    // Foreign seat with until: null MUST say "Not taking work (resume time not shared)"
    const foreignNoTime = parseSeatClosed({ until: null, others_only: true });
    assert.ok(foreignNoTime !== null);
    const foreignBanner = formatSeatClosedBanner(foreignNoTime, true, nowMs);
    assert.equal(foreignBanner.headline, "Not taking work (resume time not shared)");
    assert.equal(foreignBanner.headline.toLowerCase().includes("permanent"), false);
    assert.equal(foreignBanner.headline.toLowerCase().includes("indefinite"), false);
    assert.equal(
      formatSeatClosedTooltip(foreignNoTime, true, nowMs),
      "Not taking work (resume time not shared)",
    );

    // Own seat explicitly notes person's own messages go through
    const ownBanner = formatSeatClosedBanner(
      { until: sameDayIso, others_only: true },
      false,
      nowMs,
    );
    assert.equal(ownBanner.headline, "Not taking work until 18:30");
    assert.ok(ownBanner.detail.includes("What you write yourself goes through as usual."));

    // Seat row metadata keeps honest closed text and real working state
    const row = seatRow(
      {
        seat: "sam-review",
        state: "working",
        instance: "inst-1",
        closed: { until: null, others_only: true },
      },
      { isForeign: true },
    );
    assert.deepEqual(row.cells[0], ["state", "working"]);
    assert.deepEqual(row.cells[1], ["hours", "Not taking work (resume time not shared)"]);

    // Header button is calm when taking work normally, elevated when closed / open-now / waiting
    const calm = formatHoursHeaderState(
      { closed: false, until: null, why: null, rev: 1 },
      normalizeHoursView({
        closed: false,
        until: null,
        why: null,
        own_seats: false,
        tell_others: false,
        spans: [],
        seats: [],
        waiting: 0,
        waiting_long: [],
      }),
      nowMs,
    );
    assert.equal(calm.elevated, false);

    const closedBtn = formatHoursHeaderState(
      { closed: true, until: sameDayIso, why: "spans", rev: 2 },
      normalizeHoursView({
        closed: true,
        until: sameDayIso,
        why: "spans",
        own_seats: false,
        tell_others: false,
        spans: [],
        seats: [],
        waiting: 2,
        waiting_long: [],
      }),
      nowMs,
    );
    assert.equal(closedBtn.elevated, true);
    assert.equal(closedBtn.tone, "closed");
    assert.equal(closedBtn.label, "Closed · until 18:30");
    assert.equal(closedBtn.waitingCount, 2);
  });

  it("silently hides all Hours controls on 0.6.x local processes and on unknown_op/not_listed", async () => {
    const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
    try {
      const calls: { op: string; params: Record<string, unknown> }[] = [];
      const receipts: string[] = [];
      const ctrl = createHoursController({
        page: { hoursPopoverOpen: false, line: "my-fleet" },
        ask: async (op, params = {}) => {
          calls.push({ op, params });
          return { ok: false, error: { code: "unknown_op", message: "unknown op" } };
        },
        showReceipt: (msg) => receipts.push(msg),
        closeOtherTopPopovers: () => {},
        openOpsHours: () => {},
      });

      // Absent local.status.hours (0.6.x): never even calls hours.get
      ctrl.applyLocalHours(undefined);
      assert.equal(calls.length, 0);
      assert.equal(ctrl.isSupported(), false);
      assert.equal(dom.el("hours-btn").hidden, true);
      assert.equal(dom.el("hours-popover").hidden, true);
      assert.equal(dom.el("ops-hours-panel").hidden, true);
      assert.deepEqual(receipts, []);

      // If hours summary appears but server returns unknown_op: silently hides with zero receipts
      ctrl.applyLocalHours({ closed: false, until: null, why: null, rev: 1 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.op, "hours.get");
      assert.equal(ctrl.isSupported(), false);
      assert.equal(dom.el("hours-btn").hidden, true);
      assert.equal(dom.el("ops-hours-panel").hidden, true);
      assert.deepEqual(receipts, []);
    } finally {
      dom.restore();
    }
  });

  it("refreshes hours.get only when hours.rev changes, lists still-closed seats on Open, and sends incremental hours.set payloads including #1195 sources", async () => {
    const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
    try {
      const nowMs = new Date(2026, 11, 30, 10, 0, 0).getTime();
      const untilIso = new Date(2026, 11, 30, 18, 0, 0).toISOString();
      const calls: { op: string; params: Record<string, unknown> }[] = [];
      const receipts: string[] = [];

      let backendView: Record<string, unknown> = {
        closed: true,
        until: untilIso,
        why: "spans",
        own_seats: false,
        tell_others: false,
        spans: [{ days: [...HOURS_DAYS], from: "22:00", to: "08:00" }],
        seats: [
          {
            line: "my-fleet",
            seat: "dsh-qa",
            closed: true,
            until: untilIso,
            spans: [{ days: [...HOURS_DAYS], from: "00:00", to: "23:59" }],
          },
        ],
        waiting: 1,
        waiting_long: [],
      };

      const page = { hoursPopoverOpen: false, line: "my-fleet" };
      const ctrl = createHoursController({
        page,
        now: () => nowMs,
        ask: async (op, params = {}) => {
          calls.push({ op, params });
          if (op === "hours.get") return { ok: true, result: structuredClone(backendView) };
          if (op === "hours.now") {
            const st = params["state"];
            if (st === "open") {
              backendView = {
                ...backendView,
                closed: false,
                why: "now",
                until: (params["until"] as string | undefined) ?? untilIso,
              };
            } else if (st === "normal") {
              backendView = { ...backendView, closed: false, why: null, until: null };
            }
            return { ok: true, result: structuredClone(backendView) };
          }
          if (op === "hours.set") {
            if (params["line"] !== undefined && params["seat"] !== undefined) {
              const nextSpans = params["spans"] as unknown[];
              const rest = (backendView["seats"] as Record<string, unknown>[]).filter(
                (s) => s["line"] !== params["line"] || s["seat"] !== params["seat"],
              );
              backendView = {
                ...backendView,
                seats:
                  nextSpans.length === 0
                    ? rest
                    : [
                        ...rest,
                        {
                          line: params["line"],
                          seat: params["seat"],
                          closed: true,
                          until: untilIso,
                          spans: nextSpans,
                        },
                      ],
              };
            } else {
              backendView = {
                ...backendView,
                ...(params["spans"] !== undefined ? { spans: params["spans"] } : {}),
                ...(params["own_seats"] !== undefined ? { own_seats: params["own_seats"] } : {}),
                ...(params["sources"] !== undefined ? { sources: params["sources"] } : {}),
                ...(params["tell_others"] !== undefined
                  ? { tell_others: params["tell_others"] }
                  : {}),
              };
            }
            return { ok: true, result: structuredClone(backendView) };
          }
          return { ok: false, error: { code: "unknown_op" } };
        },
        showReceipt: (msg) => receipts.push(msg),
        closeOtherTopPopovers: () => {},
        openOpsHours: () => {},
      });

      // Initial rev=1 triggers hours.get once; repeat rev=1 does NOT re-fetch (zero polling)
      ctrl.applyLocalHours({ closed: true, until: untilIso, why: "spans", rev: 1 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(calls.filter((c) => c.op === "hours.get").length, 1);

      ctrl.applyLocalHours({ closed: true, until: untilIso, why: "spans", rev: 1 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(calls.filter((c) => c.op === "hours.get").length, 1);

      // rev=2 triggers an immediate live refresh
      ctrl.applyLocalHours({ closed: true, until: untilIso, why: "spans", rev: 2 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(calls.filter((c) => c.op === "hours.get").length, 2);

      // Overnight indicator renders on 22:00 -> 08:00 span in Ops panel
      const opsPanel = dom.el("ops-hours-panel");
      assert.equal(opsPanel.hidden, false);
      assert.equal(
        dom.findAll(opsPanel, (n) => n.getAttribute("data-hours-overnight") === "true").length,
        1,
      );

      // Without #1195 `sources` field in hours.get, sources toggle stays absent
      assert.equal(dom.root.querySelector("#hours-sources-toggle"), null);

      // Open popover and click Open -> must explicitly name still-closed seat `my-fleet:dsh-qa`
      ctrl.togglePopover();
      const pop = dom.el("hours-popover");
      const openBtn = dom.findAll(pop, (n) => n.getAttribute("data-hours-now") === "open")[0];
      assert.ok(openBtn !== undefined);
      openBtn.listeners["click"]?.[0]?.({});
      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual(calls.at(-1), { op: "hours.now", params: { state: "open" } });
      assert.equal(stillClosedSeatsAfterOpen(ctrl.currentView()).length, 1);
      const stillBox = dom.findAll(
        pop,
        (n) => n.getAttribute("data-hours-still-closed") === "true",
      )[0];
      assert.ok(stillBox !== undefined);
      assert.ok(dom.textOf(stillBox).includes("my-fleet:dsh-qa"));
      assert.ok((receipts.at(-1) ?? "").includes("my-fleet:dsh-qa"));

      // Toggling own_seats sends ONLY { own_seats: true }
      const ownChk = dom.el("hours-own-seats-toggle");
      ownChk.checked = true;
      ownChk.listeners["change"]?.[0]?.({});
      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual(calls.at(-1), { op: "hours.set", params: { own_seats: true } });

      // Toggling tell_others sends ONLY { tell_others: true }
      const tellChk = dom.el("hours-tell-others-toggle");
      tellChk.checked = true;
      tellChk.listeners["change"]?.[0]?.({});
      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual(calls.at(-1), { op: "hours.set", params: { tell_others: true } });

      // Clearing per-seat override sends ONLY { line, seat, spans: [] } (zero booleans)
      const clearSeatBtn = dom.findAll(
        opsPanel,
        (n) => n.getAttribute("data-hours-seat-clear") === "my-fleet:dsh-qa",
      )[0];
      assert.ok(clearSeatBtn !== undefined);
      clearSeatBtn.listeners["click"]?.[0]?.({});
      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual(calls.at(-1), {
        op: "hours.set",
        params: { line: "my-fleet", seat: "dsh-qa", spans: [] },
      });

      // Now simulate #1195 backend returning `sources: false` on rev=3 -> renders sources switch beside own_seats
      backendView = { ...backendView, sources: false };
      ctrl.applyLocalHours({ closed: false, until: null, why: null, rev: 3 });
      await new Promise((r) => setTimeout(r, 0));
      const sourcesChk = dom.el("hours-sources-toggle");
      assert.equal(sourcesChk.checked, false);
      sourcesChk.checked = true;
      sourcesChk.listeners["change"]?.[0]?.({});
      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual(calls.at(-1), { op: "hours.set", params: { sources: true } });
    } finally {
      dom.restore();
    }
  });

  it("renders stage=closed distinctly as Waiting (closed) and allows queue.drop removal", async () => {
    assert.equal(canDropQueueStage("closed"), true);
    assert.equal(canDropQueueStage("hold"), true);
    assert.equal(canDropQueueStage("handed"), false);

    const msgId = "01JFN000000000000000000999";
    const untilIso = new Date(Date.now() + 2 * 3600_000).toISOString();
    const rows = queueRows([
      {
        message: { id: msgId, subject: "seat.dsh-qa" },
        stage: "closed",
        mode: "turn",
        until: untilIso,
      },
      {
        message: { id: "01JFN000000000000000000998", subject: "seat.dsh-qa" },
        stage: "hold",
        mode: "hold",
      },
    ]);
    assert.ok(rows[0]?.text.startsWith("Waiting (closed)"));
    assert.ok(rows[1]?.text.startsWith("hold "));

    const dom = installFakeDom([
      "seat-drawer",
      "drawer-backdrop",
      "drawer-overview-pane",
      "drawer-transcript-pane",
      "drawer-closed-sec",
      "drawer-describe-sec",
      "drawer-ephemeral-sec",
      "drawer-question-sec",
      "drawer-health-sec",
      "drawer-bg-sec",
      "drawer-steps-sec",
      "drawer-steps",
      "drawer-stats-sec",
      "drawer-result-sec",
      "drawer-lost",
      "drawer-detail",
      "drawer-host-ic",
      "drawer-seat-name",
      "drawer-seat-state",
      "drawer-seat-sub",
      "drawer-actions",
      "drawer-tabs",
      "drawer-tab-overview",
      "drawer-tab-transcript",
      "drawer-tx-badge",
      "drawer-tx-list",
      "drawer-tx-rail",
      "drawer-tx-notice",
      "drawer-tx-broken",
      "drawer-queue",
      "drawer-queue-cnt",
      "drawer-composer",
      "drawer-compose-warn",
      "drawer-compose-perm-note",
      "drawer-sent-list",
      "drawer-fanout-bar",
      "drawer-attach-tray",
      "drawer-ref-popover",
      "drawer-compose-file",
      "drawer-compose-input",
      "drawer-compose-now-note",
      "drawer-compose-hint",
      "drawer-compose-attach",
      "drawer-compose-at",
      "drawer-compose-delivery",
      "drawer-compose-turn",
      "drawer-compose-now",
      "drawer-compose-send",
      "link-confirm-sheet",
      "link-confirm-backdrop",
    ]);
    try {
      const dropCalls: Record<string, unknown>[] = [];
      let queueList: Record<string, unknown>[] = [
        {
          message: {
            id: msgId,
            ts: new Date().toISOString(),
            subject: "seat.dsh-qa",
            from: { kind: "seat", name: "sam-core" },
            body: "Please run nightly regression suite.",
          },
          stage: "closed",
          mode: "turn",
          until: untilIso,
        },
      ];

      const page = {
        line: "my-fleet",
        me: "alice",
        localDevice: "alice-laptop",
        connected: true,
        drawerTab: "overview",
        queueSeat: "dsh-qa",
        queueLine: "my-fleet",
        queueRefresh: null,
        queueTickets: {
          seq: 0,
          begin: () => 1,
          current: () => true,
        },
        status: {
          objects: new Map([
            [
              "dsh-qa",
              {
                seat: "dsh-qa",
                state: "working",
                instance: "inst-dsh",
                host: "dsh",
                user: "alice",
                device_name: "alice-laptop",
                closed: { until: untilIso, others_only: true },
              },
            ],
          ]),
        },
        allLines: new Map(),
        messages: new Map(),
        threads: new Map(),
        transcriptSeat: null,
        transcriptItems: [],
        transcriptFollowId: null,
        transcriptError: null,
        transcriptFilter: "chat",
        rules: null,
        localRawStatus: null,
        capabilities: { supportsApiV1: true },
        sessionListSupported: false,
      };

      const drawer = createSeatDrawerController({
        page,
        el: (id) => dom.el(id) as never,
        ask: async (op, params = {}) => {
          if (op === "queue.list") return { ok: true, result: [...queueList] };
          if (op === "queue.drop") {
            dropCalls.push(params);
            queueList = [];
            return {
              ok: true,
              result: { dropped: [{ id: msgId, sender: "sam-core", told: true }], kept: [] },
            };
          }
          return { ok: true, result: null };
        },
        sendWs: () => true,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        copyText: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        isHoursSupported: () => true,
        openOpsHours: () => {},
        draw: () => {},
      });

      drawer.renderSeatDrawer();
      const closedSec = dom.el("drawer-closed-sec");
      assert.equal(closedSec.hidden, false);
      assert.ok(dom.textOf(closedSec).includes("Not taking work until"));
      assert.ok(dom.textOf(closedSec).includes("What you write yourself goes through as usual."));
      assert.equal(dom.el("drawer-seat-state").textContent, "working");

      await drawer.loadQueue();
      const qEl = dom.el("drawer-queue");
      assert.ok(dom.textOf(qEl).includes("Waiting (closed)"));

      const askBtn = dom.findAll(qEl, (n) => n.getAttribute("data-q-drop-ask") === msgId)[0];
      assert.ok(askBtn !== undefined, "stage=closed message must expose Take out button");
      askBtn.listeners["click"]?.[0]?.({});
      const yesBtn = dom.findAll(qEl, (n) => n.getAttribute("data-q-drop-yes") === msgId)[0];
      assert.ok(yesBtn !== undefined);
      yesBtn.listeners["click"]?.[0]?.({});
      await new Promise((r) => setTimeout(r, 0));

      assert.deepEqual(dropCalls, [{ seat: "dsh-qa", message_ids: [msgId] }]);
      assert.equal(dom.el("drawer-queue-cnt").textContent, "0");
    } finally {
      dom.restore();
    }
  });

  it("renders a Closed shoulder badge on the board canvas while keeping real working state", () => {
    const dom = installFakeDom([
      "territory-viewport",
      "territory-graph",
      "canvas-minimap",
      "canvas-tooltip",
      "canvas-meta",
      "account-rail",
      "line-badges",
      "ctrl-clear-focus",
      "ctrl-reset-pos",
    ]);
    try {
      const host = dom.el("territory-graph");
      const vp = dom.el("territory-viewport");
      (vp as unknown as Record<string, unknown>)["clientWidth"] = 1280;
      (vp as unknown as Record<string, unknown>)["clientHeight"] = 720;
      (vp as unknown as Record<string, unknown>)["getBoundingClientRect"] = () => ({
        left: 0,
        top: 0,
        width: 1280,
        height: 720,
      });
      const tip = dom.el("canvas-tooltip");
      renderTerritoryCanvas({
        doc: (globalThis as Record<string, unknown>)["document"] as never,
        graphHost: host as never,
        viewportEl: vp as never,
        minimapEl: dom.el("canvas-minimap") as never,
        tooltipEl: tip as never,
        metaEl: dom.el("canvas-meta") as never,
        accountRailEl: dom.el("account-rail") as never,
        lineBadgesEl: dom.el("line-badges") as never,
        clearFocusBtn: dom.el("ctrl-clear-focus") as never,
        resetPosBtn: dom.el("ctrl-reset-pos") as never,
        line: "team-line",
        objects: new Map<string, Record<string, unknown>>([
          [
            "dsh-qa",
            {
              seat: "dsh-qa",
              state: "working",
              instance: "inst-1",
              host: "dsh",
              user: "alice",
              device_name: "alice-laptop",
              closed: { until: "2026-12-30T18:00:00.000Z", others_only: true },
            },
          ],
          [
            "sam-review",
            {
              seat: "sam-review",
              state: "working",
              instance: "inst-2",
              host: "claude-code",
              user: "sam",
              device_name: null,
              remote_reason: null,
              closed: { until: null, others_only: true },
            },
          ],
        ]),
        rules: null,
        messages: new Map(),
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "alice-laptop",
        me: "alice",
        lens: "flow",
        permActor: "__person__",
        showRules: false,
        activeOnly: false,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: null,
        highlightAccount: null,
        expandedPools: new Set(),
        collabVisibility: new Map(),
        nodeOffsets: new Map(),
        getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
        onPanToSvg: () => {},
        onInteractionChange: () => {},
        onOffsetsChanged: () => {},
        onSelectSeat: () => {},
        onClickOperator: () => {},
        onSelectPermActor: () => {},
        onInspectAirlock: () => {},
        onToggleNodeSelect: () => {},
        onPortConnect: () => {},
        onTogglePool: () => {},
        onToggleCollabVis: () => {},
        onHoverAccount: () => {},
        onClickAccount: () => {},
      });

      const badges = dom.findAll(host, (n) => n.getAttribute("data-closed-seat") !== null);
      assert.deepEqual(badges.map((b) => b.getAttribute("data-closed-seat")).sort(), [
        "dsh-qa",
        "sam-review",
      ]);
      for (const b of badges) {
        assert.ok(dom.textOf(b).includes("Closed"));
      }
      // Neither working seat is marked offline
      const dshCard = dom.findAll(host, (n) => n.getAttribute("data-seat") === "dsh-qa")[0];
      assert.ok(dshCard !== undefined);
      assert.equal(dshCard.className.includes("is-offline"), false);
      assert.ok(dom.findAll(dshCard, (n) => n.className.includes("t-dot-working")).length >= 1);
    } finally {
      dom.restore();
    }
  });

  it("renders hours.get ignored entries safely as pure data (escaping XSS, control, and bidi characters) and clears them when saving schedule", async () => {
    const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
    try {
      const xssRaw = '{"future":"<img src=x onerror=alert(1)>\\u0007\\u202e"}';
      const controlRaw = '{"v2":"\x07\u202e<script>boom()</script>"}';
      let currentIgnored = [xssRaw, controlRaw];
      const calls: { op: string; params: Record<string, unknown> }[] = [];
      const page: Record<string, unknown> = { line: "default", hoursPopoverOpen: false };
      const ctrl = createHoursController({
        page,
        ask: async (op, params = {}) => {
          calls.push({ op, params });
          if (op === "hours.get") {
            return {
              ok: true,
              result: {
                closed: false,
                until: null,
                why: null,
                own_seats: false,
                tell_others: false,
                spans: [{ days: ["mon", "tue"], from: "22:00", to: "08:00" }],
                seats: [],
                waiting: 0,
                waiting_long: [],
                ignored: [...currentIgnored],
              },
            };
          }
          if (op === "hours.set") {
            if (Array.isArray(params["spans"])) currentIgnored = [];
            return {
              ok: true,
              result: {
                closed: false,
                until: null,
                why: null,
                own_seats: false,
                tell_others: false,
                spans: Array.isArray(params["spans"])
                  ? params["spans"]
                  : [{ days: ["mon", "tue"], from: "22:00", to: "08:00" }],
                seats: [],
                waiting: 0,
                waiting_long: [],
                ignored: [...currentIgnored],
              },
            };
          }
          return { ok: true, result: null };
        },
        showReceipt: () => {},
        closeOtherTopPopovers: () => {},
        openOpsHours: () => {},
      });

      ctrl.applyLocalHours({ closed: false, until: null, why: null, rev: 1 });
      await new Promise((r) => setTimeout(r, 0));

      // Header button elevates calmly so someone counting on those hours notices
      const btn = dom.el("hours-btn");
      assert.equal(btn.hidden, false);
      assert.ok(btn.className.includes("is-elevated"));
      assert.ok(dom.textOf(btn).includes("2 hours warnings"));

      // Header popover shows ignored summary preview as pure data
      ctrl.togglePopover();
      const pop = dom.el("hours-popover");
      const popSummary = dom.findAll(
        pop,
        (n) => n.getAttribute("data-hours-ignored-summary") === "true",
      )[0];
      assert.ok(popSummary !== undefined, "expected ignored summary in header popover");
      const previewCode = dom.findAll(popSummary, (n) => n.tag === "code")[0];
      assert.ok(previewCode !== undefined);
      assert.equal(previewCode.children.length, 0, "ignored preview must be pure text, no HTML");
      assert.equal(previewCode.textContent, xssRaw);

      // Ops -> Hours renders every ignored string as escaped pure data inside <code>
      const ops = dom.el("ops-hours-panel");
      const igBox = dom.findAll(ops, (n) => n.getAttribute("data-hours-ignored") === "true")[0];
      assert.ok(igBox !== undefined, "expected ignored notice box in Ops -> Hours");
      const items = dom.findAll(igBox, (n) => n.tag === "code");
      assert.equal(items.length, 2);
      assert.equal(items[0]?.children.length, 0);
      assert.equal(items[0]?.textContent, xssRaw);
      assert.equal(items[1]?.children.length, 0);
      assert.ok(
        items[1]?.textContent.includes("␇"),
        "C0 control char must be rendered as visible picture",
      );
      assert.ok(
        items[1]?.textContent.includes("⟨U+202E⟩"),
        "bidi override must be rendered as visible U+202E mark",
      );
      assert.ok(
        items[1]?.textContent.includes("<script>boom()</script>"),
        "HTML tags stay literal textContent",
      );

      // Save schedule button is enabled even before dirtying spans so operator can clear ignored entries
      const saveBtn = dom.el("hours-save-spans-btn");
      assert.equal(saveBtn.disabled, false);
      saveBtn.listeners["click"]?.[0]?.({});
      await new Promise((r) => setTimeout(r, 0));

      assert.equal(
        calls.some((c) => c.op === "hours.set" && Array.isArray(c.params["spans"])),
        true,
      );
      assert.equal(
        dom.findAll(ops, (n) => n.getAttribute("data-hours-ignored") === "true").length,
        0,
        "ignored box disappears once backend clears ignored entries",
      );
    } finally {
      dom.restore();
    }
  });

  it("enforces the 32-span cap and preserves user draft without saving on bad_request errors", async () => {
    const thirtyThree = Array.from({ length: MAX_HOURS_SPANS + 1 }, () => ({
      days: ["mon"],
      from: "22:00",
      to: "08:00",
    }));
    const capErr = validateHoursSpans(thirtyThree);
    assert.ok(capErr !== null && capErr.includes("32"));

    const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
    try {
      const receipts: { msg: string; isError: boolean }[] = [];
      const thirtyTwo = Array.from({ length: MAX_HOURS_SPANS }, (_, i) => ({
        days: ["mon"],
        from: `${String(i % 23).padStart(2, "0")}:00`,
        to: `${String((i % 23) + 1).padStart(2, "0")}:00`,
      }));
      const page: Record<string, unknown> = { line: "default", hoursPopoverOpen: false };
      const ctrl = createHoursController({
        page,
        ask: async (op) => {
          if (op === "hours.get") {
            return {
              ok: true,
              result: {
                closed: false,
                until: null,
                why: null,
                own_seats: false,
                tell_others: false,
                spans: thirtyTwo,
                seats: [],
                waiting: 0,
                waiting_long: [],
                ignored: [],
              },
            };
          }
          if (op === "hours.set") {
            return {
              ok: false,
              error: { code: "bad_request", message: "at most 32 spans" },
            };
          }
          return { ok: true, result: null };
        },
        showReceipt: (msg, isError = false) => receipts.push({ msg, isError }),
        closeOtherTopPopovers: () => {},
        openOpsHours: () => {},
      });

      ctrl.applyLocalHours({ closed: false, until: null, why: null, rev: 1 });
      await new Promise((r) => setTimeout(r, 0));

      const ops = dom.el("ops-hours-panel");
      const addBtn = dom.el("hours-add-span-btn");
      assert.equal(addBtn.disabled, true, "Add span button disables at 32 spans");
      assert.ok(
        dom.findAll(ops, (n) => n.getAttribute("data-hours-span-limit") === "true").length === 1,
        "renders explicit 32-span limit note",
      );

      // Modify first span (marks draft dirty), then simulate server bad_request
      const removeBtns = dom.findAll(ops, (n) => n.className.includes("hrs-span-remove"));
      removeBtns[0]?.listeners["click"]?.[0]?.({});
      assert.equal(dom.findAll(ops, (n) => n.className === "hrs-span-row").length, 31);

      const saveBtn = dom.el("hours-save-spans-btn");
      assert.equal(saveBtn.disabled, false);
      saveBtn.listeners["click"]?.[0]?.({});
      await new Promise((r) => setTimeout(r, 0));

      // Error is shown clearly, user's 31-row draft stays intact & dirty, and NO saved receipt fires
      const errEl = dom.findAll(ops, (n) => n.className === "hrs-err")[0];
      assert.ok(errEl !== undefined);
      assert.ok(errEl.textContent.includes("at most 32 spans"));
      assert.ok(errEl.textContent.includes("nothing changed"));
      assert.equal(dom.findAll(ops, (n) => n.className === "hrs-span-row").length, 31);
      assert.equal(dom.el("hours-save-spans-btn").disabled, false);
      assert.deepEqual(receipts, []);
    } finally {
      dom.restore();
    }
  });

  it("closes the real #1283 local process + CliBackend + UiServer loop (hours.get/set/now, ignored, bad_request, local.follow, seat.unregister, and queue.drop)", async (t) => {
    const sb = new Sandbox(t);
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));

    // Pre-seed the local SQLite hours store (NOT config.json) with one valid span and one future-version key
    assert.ok(local.store !== null);
    local.store.hours.write({
      closed: [{ days: ["mon"], from: "22:00", to: "08:00" }],
      own_seats: false,
      tell_others: false,
      seats: [],
      future_rule: "<img src=x onerror=alert(1)>",
    });

    const ctx = {
      env: { BATOLIN_HOME: sb.home },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: new AbortController().signal,
      json: true,
    } as unknown as CommandContext;
    const backend = new CliBackend({
      ctx,
      home: sb.home,
      language: "en",
      connect: connectorFor(ctx),
    });
    backend.begin(null);
    t.after(() => backend.stop());

    const srv = new UiServer({ port: 0, backend, assets: new Map(), say: () => {} });
    const port = await srv.listen();
    t.after(() => srv.stop());

    const origin = `http://127.0.0.1:${port}`;
    const token = new URL(srv.url).hash.slice("#token=".length);
    const ex = (await (
      await fetch(`${origin}/${srv.prefix}/session`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      })
    ).json()) as { ok: boolean; credential: string };
    assert.equal(ex.ok, true);

    const api = async (
      op: string,
      params: Record<string, unknown> = {},
      line?: string,
    ): Promise<{ ok: boolean; result?: unknown; error?: { code: string; message?: string } }> => {
      const res = await fetch(`${origin}/${srv.prefix}/api`, {
        method: "POST",
        headers: {
          Origin: origin,
          Authorization: `Bearer ${ex.credential}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ op, params, ...(line === undefined ? {} : { line }) }),
      });
      return (await res.json()) as {
        ok: boolean;
        result?: unknown;
        error?: { code: string; message?: string };
      };
    };

    // Wait until CliBackend establishes its connection to the real local daemon
    let initialStatus: Record<string, unknown> = {};
    await until(async () => {
      const st = await api("local.status");
      if (st.ok && st.result !== null && typeof st.result === "object") {
        initialStatus = st.result as Record<string, unknown>;
        return true;
      }
      return false;
    }, 5_000);

    const initialHours = parseLocalHoursSummary(initialStatus["hours"]);
    assert.ok(initialHours !== null, "real #1283 local.status must include hours summary");
    assert.equal(initialHours.closed, false);

    // 1. Real hours.get returns ignored future_rule; UI controller renders it safely as pure data
    const get1 = await api("hours.get");
    assert.equal(get1.ok, true);
    const view1 = normalizeHoursView(get1.result);
    assert.ok(view1 !== null);
    assert.equal(view1.spans.length, 1);
    assert.equal(view1.ignored.length, 1);
    assert.match(view1.ignored[0] ?? "", /future_rule/);

    // 2. Real hours.set rejects >32 spans and from===to with bad_request without mutating store
    const tooMany = Array.from({ length: 33 }, () => ({
      days: ["mon"],
      from: "22:00",
      to: "08:00",
    }));
    const badCap = await api("hours.set", { spans: tooMany });
    assert.equal(badCap.ok, false);
    assert.equal(badCap.error?.code, "bad_request");

    const badEqual = await api("hours.set", {
      spans: [{ days: ["mon"], from: "09:00", to: "09:00" }],
    });
    assert.equal(badEqual.ok, false);
    assert.equal(badEqual.error?.code, "bad_request");

    const afterBad = normalizeHoursView((await api("hours.get")).result);
    assert.equal(afterBad?.spans.length, 1, "bad_request must leave stored spans untouched");
    assert.equal(afterBad?.ignored.length, 1, "bad_request must leave ignored intact");

    // 3. Subscribe to real local.follow and verify saving computer spans bumps hours.rev & clears ignored
    const followRevs: number[] = [];
    const lf = await backend.follow("local.follow", {}, null, (ev) => {
      const st = ev["status"] as Record<string, unknown> | undefined;
      const h = parseLocalHoursSummary(st?.["hours"]);
      if (h !== null) followRevs.push(h.rev);
    });
    t.after(() => lf.close());

    const setComp = await api("hours.set", {
      spans: [{ days: ["mon", "tue"], from: "22:00", to: "08:00" }],
    });
    assert.equal(setComp.ok, true);
    const view2 = normalizeHoursView(setComp.result);
    assert.ok(view2 !== null);
    assert.deepEqual(view2.ignored, [], "saving computer spans clears unrecognized entries");
    assert.deepEqual(view2.spans, [{ days: ["mon", "tue"], from: "22:00", to: "08:00" }]);
    await until(() => followRevs.some((r) => r > initialHours.rev), 5_000);

    // 4. Register two real seats on default line, set per-seat override, hold own-seat message in stage=closed,
    //    drop it via UiServer queue.drop, then confirm operator seat.unregister deletes seat hours automatically.
    const op = await sb.raw();
    t.after(() => op.close());
    await op.hello({ line: "default" });
    const regWorker = ok(await op.request("seat.register", { name: "worker" }));
    const regSender = ok(await op.request("seat.register", { name: "sender" }));
    const workerConn = await sb.raw();
    const senderConn = await sb.raw();
    t.after(() => {
      workerConn.close();
      senderConn.close();
    });
    await workerConn.hello({ credential: regWorker["credential"] });
    await senderConn.hello({ credential: regSender["credential"] });

    // Enable own_seats and set a per-seat override on default:worker, then close computer via hours.now
    assert.equal((await api("hours.set", { own_seats: true })).ok, true);
    assert.equal(
      (
        await api("hours.set", {
          line: "default",
          seat: "worker",
          spans: [{ days: ["mon"], from: "22:00", to: "08:00" }],
        })
      ).ok,
      true,
    );
    const closedNow = await api("hours.now", { state: "closed" });
    assert.equal(closedNow.ok, true);
    assert.equal(normalizeHoursView(closedNow.result)?.closed, true);

    // Message from @sender to @worker waits in stage="closed" while closed with own_seats=true
    ok(
      await senderConn.request("msg.publish", {
        subject: "seat.worker",
        body: "held while closed",
        deliver: "turn",
      }),
    );

    const qRes = await api("queue.list", { seat: "worker" }, "default");
    assert.equal(qRes.ok, true);
    const rows = queueRows(qRes.result as never);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.stage, "closed");
    assert.equal(canDropQueueStage(rows[0]?.stage), true);

    // Take out the held message through UiServer queue.drop
    const msgId = rows[0]?.messageId ?? "";
    assert.notEqual(msgId, "");
    const dropRes = await api("queue.drop", { seat: "worker", message_ids: [msgId] }, "default");
    assert.equal(dropRes.ok, true);
    assert.equal(
      queueRows((await api("queue.list", { seat: "worker" }, "default")).result as never).length,
      0,
    );

    // Reopen via hours.now normal
    const normalRes = await api("hours.now", { state: "normal" });
    assert.equal(normalRes.ok, true);
    assert.equal(normalizeHoursView(normalRes.result)?.closed, false);

    // Operator seat.unregister removes default:worker's per-seat hours automatically (#1283)
    const beforeUnreg = normalizeHoursView((await api("hours.get")).result);
    assert.equal(
      beforeUnreg?.seats.some((s) => s.line === "default" && s.seat === "worker"),
      true,
    );
    ok(await op.request("seat.unregister", { seat: "worker" }));
    const afterUnreg = normalizeHoursView((await api("hours.get")).result);
    assert.equal(
      afterUnreg?.seats.some((s) => s.line === "default" && s.seat === "worker"),
      false,
      "operator removing a seat must remove its per-seat hours automatically",
    );
  });

  it("keeps <input type=time> mounted and focused during keyboard edits in both computer and seat span editors (P0)", async () => {
    const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
    try {
      const calls: { op: string; params: Record<string, unknown> }[] = [];
      let backendView: Record<string, unknown> = {
        closed: false,
        until: null,
        why: null,
        spans: [{ days: ["mon", "tue", "wed", "thu", "fri"], from: "22:00", to: "08:00" }],
        own_seats: false,
        tell_others: false,
        seats: [
          {
            line: "default",
            seat: "worker",
            spans: [{ days: ["sat", "sun"], from: "12:00", to: "18:00" }],
            closed: false,
            until: null,
          },
        ],
        waiting: 0,
        waiting_long: [],
        ignored: [],
      };
      const page: Record<string, unknown> = { hoursPopoverOpen: false, line: "default" };
      const ctrl = createHoursController({
        page,
        ask: async (op: string, params?: Record<string, unknown>) => {
          calls.push({ op, params: params ?? {} });
          if (op === "hours.get") return { ok: true, result: backendView };
          if (op === "hours.set") {
            if (params?.["line"] !== undefined) {
              backendView = {
                ...backendView,
                seats: [
                  {
                    line: params["line"],
                    seat: params["seat"],
                    spans: params["spans"],
                    closed: false,
                    until: null,
                  },
                ],
              };
            } else if (params?.["spans"] !== undefined) {
              backendView = { ...backendView, spans: params["spans"] };
            }
            return { ok: true, result: backendView };
          }
          return { ok: true, result: backendView };
        },
        showReceipt: () => {},
        closeOtherTopPopovers: () => {},
        openOpsHours: () => {},
      });

      ctrl.applyLocalHours({ closed: false, until: null, why: null, rev: 1 });
      await new Promise((r) => setTimeout(r, 0));

      const panel = dom.el("ops-hours-panel");
      const spansList = dom.el("hours-spans-list");
      const timeInputs = spansList.querySelectorAll("input");
      assert.equal(timeInputs.length, 2);
      const [fromInp, toInp] = timeInputs;
      assert.ok(fromInp !== undefined && toInp !== undefined);
      const saveBtn = dom.el("hours-save-spans-btn");
      assert.equal(saveBtn.disabled, true);
      assert.ok(spansList.querySelector('[data-hours-overnight="true"]') !== null);

      // Edit From: 22:00 -> 06:00 (06:00 -> 08:00 is daytime, no longer overnight; same DOM nodes & focus preserved)
      fromInp.focus();
      fromInp.value = "06:00";
      fromInp.listeners["input"]?.[0]?.({});
      assert.equal(spansList.querySelectorAll("input")[0], fromInp);
      assert.equal(dom.activeElement(), fromInp);
      assert.equal(fromInp.parentNode !== null, true);
      assert.equal(spansList.querySelector('[data-hours-overnight="true"]'), null);
      assert.equal(saveBtn.disabled, false);

      // Edit To: 08:00 -> 05:30 (06:00 -> 05:30 crosses midnight again; From stays 06:00, not stale 22:00!)
      toInp.focus();
      toInp.value = "05:30";
      toInp.listeners["input"]?.[0]?.({});
      assert.equal(dom.activeElement(), toInp);
      assert.ok(spansList.querySelector('[data-hours-overnight="true"]') !== null);

      saveBtn.listeners["click"]?.[0]?.({});
      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual(calls.at(-1), {
        op: "hours.set",
        params: {
          spans: [{ days: ["mon", "tue", "wed", "thu", "fri"], from: "06:00", to: "05:30" }],
        },
      });

      // Verify per-seat override editor keeps <input type="time"> mounted and submits live times
      const editSeatBtn = panel.querySelectorAll("button").find((b) => b.textContent === "Edit");
      assert.ok(editSeatBtn !== undefined);
      editSeatBtn.listeners["click"]?.[0]?.({});

      const seatEditor = dom.el("hours-seat-editor");
      const seatTimeInputs = seatEditor.querySelectorAll(".hrs-time-input");
      assert.equal(seatTimeInputs.length, 2);
      const [seatFrom, seatTo] = seatTimeInputs;
      assert.ok(seatFrom !== undefined && seatTo !== undefined);
      assert.equal(seatEditor.querySelector('[data-hours-overnight="true"]'), null);

      seatFrom.focus();
      seatFrom.value = "23:00";
      seatFrom.listeners["input"]?.[0]?.({});
      assert.equal(dom.activeElement(), seatFrom);
      assert.equal(seatFrom.parentNode !== null, true);
      assert.ok(seatEditor.querySelector('[data-hours-overnight="true"]') !== null);

      seatTo.focus();
      seatTo.value = "06:15";
      seatTo.listeners["input"]?.[0]?.({});
      assert.equal(dom.activeElement(), seatTo);

      dom.el("hours-seat-save-btn").listeners["click"]?.[0]?.({});
      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual(calls.at(-1), {
        op: "hours.set",
        params: {
          line: "default",
          seat: "worker",
          spans: [{ days: ["sat", "sun"], from: "23:00", to: "06:15" }],
        },
      });
    } finally {
      dom.restore();
    }
  });

  it("reports own remote computer (elsewhere) with until=null as resume time not shared (P1-1)", () => {
    const nowMs = Date.parse("2026-12-30T10:00:00.000Z");
    const closedNoTime = { until: null, others_only: true };

    // Own remote computer (`isForeign=false, elsewhere=true`): must NOT claim "until changed back"
    const remoteOwnBanner = formatSeatClosedBanner(closedNoTime, false, nowMs, true);
    assert.equal(remoteOwnBanner.headline, "Not taking work (resume time not shared)");
    assert.match(remoteOwnBanner.detail, /What you write yourself goes through as usual/);
    assert.equal(
      formatSeatClosedTooltip(closedNoTime, false, nowMs, true),
      "Not taking work (resume time not shared)",
    );

    // Local own computer (`isForeign=false, elsewhere=false`): keeps "until changed back"
    const localOwnBanner = formatSeatClosedBanner(closedNoTime, false, nowMs, false);
    assert.equal(localOwnBanner.headline, "Not taking work until changed back");
    assert.equal(
      formatSeatClosedTooltip(closedNoTime, false, nowMs, false),
      "Closed · until changed back",
    );

    // seatRow metadata reflects `elsewhere` accurately
    const remoteRow = seatRow(
      { seat: "remote-worker", instance: "1.1", state: "idle", closed: closedNoTime },
      { isForeign: false, elsewhere: true },
    );
    assert.deepEqual(
      remoteRow.cells.find(([k]) => k === "hours"),
      ["hours", "Not taking work (resume time not shared)"],
    );
    const localRow = seatRow(
      { seat: "local-worker", instance: "1.1", state: "idle", closed: closedNoTime },
      { isForeign: false, elsewhere: false },
    );
    assert.deepEqual(
      localRow.cells.find(([k]) => k === "hours"),
      ["hours", "Closed · until changed back"],
    );
  });

  it("prevents stale hours.get/write races, blocks save re-entrancy, and retries same rev after transient failure (P1-2)", async () => {
    const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
    try {
      const baseView = {
        closed: false,
        until: null,
        why: null,
        spans: [] as { days: string[]; from: string; to: string }[],
        own_seats: false,
        tell_others: false,
        seats: [],
        waiting: 0,
        waiting_long: [],
        ignored: [],
      };
      type Pending = {
        op: string;
        params: Record<string, unknown>;
        resolve: (v: unknown) => void;
      };
      const pending: Pending[] = [];
      const page: Record<string, unknown> = { hoursPopoverOpen: false, line: "default" };
      const ctrl = createHoursController({
        page,
        ask: (op: string, params?: Record<string, unknown>) =>
          new Promise((resolve) => {
            pending.push({ op, params: params ?? {}, resolve });
          }),
        showReceipt: () => {},
        closeOtherTopPopovers: () => {},
        openOpsHours: () => {},
      });

      const nextPending = (): Pending => {
        const item = pending.shift();
        assert.ok(item !== undefined, "expected a pending RPC");
        return item;
      };

      // 1. Transient failure on rev=1 must NOT lock lastFetchedRev=1
      ctrl.applyLocalHours({ closed: false, until: null, why: null, rev: 1 });
      assert.equal(pending.length, 1);
      assert.equal(pending[0]?.op, "hours.get");
      nextPending().resolve({ ok: false, error: { code: "transient", message: "timed out" } });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(ctrl.currentView(), null);

      // Same rev=1 pushed again -> retries hours.get cleanly!
      ctrl.applyLocalHours({ closed: false, until: null, why: null, rev: 1 });
      assert.equal(pending.length, 1);
      assert.equal(pending[0]?.op, "hours.get");
      nextPending().resolve({ ok: true, result: baseView });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(ctrl.currentView()?.closed, false);

      // 2. Stale in-flight hours.get resolving AFTER applyNow must NOT overwrite newer write view
      const slowGet = ctrl.refresh(2);
      assert.equal(pending.length, 1);
      const staleGetReq = nextPending();
      const nowPromise = ctrl.applyNow("closed", null);
      assert.equal(pending.length, 1);
      const nowReq = nextPending();
      nowReq.resolve({ ok: true, result: { ...baseView, closed: true, why: "now" } });
      await nowPromise;
      assert.equal(ctrl.currentView()?.closed, true);

      // Now the stale hours.get from before applyNow resolves with closed=false -> MUST be ignored!
      staleGetReq.resolve({ ok: true, result: { ...baseView, closed: false, why: null } });
      await slowGet;
      assert.equal(ctrl.currentView()?.closed, true);

      // 3. Re-entrancy guard on saveComputerSpans and saveSeatSpans
      const span = [{ days: ["mon" as const], from: "22:00", to: "08:00" }];
      const p1 = ctrl.saveComputerSpans(span);
      const p2 = ctrl.saveComputerSpans(span);
      assert.equal(pending.length, 1, "concurrent saveComputerSpans must be guarded");
      nextPending().resolve({ ok: true, result: { ...baseView, closed: true, spans: span } });
      await Promise.all([p1, p2]);

      const s1 = ctrl.saveSeatSpans("default", "worker", span);
      const s2 = ctrl.saveSeatSpans("default", "worker", span);
      assert.equal(pending.length, 1, "concurrent saveSeatSpans must be guarded");
      nextPending().resolve({ ok: true, result: { ...baseView, closed: true, spans: span } });
      await Promise.all([s1, s2]);

      // 4. Out-of-order concurrent writes (applyNow starts first, saveFlag starts second & finishes
      //    first): older applyNow result must NOT clobber saveFlag's view and triggers reconcile refresh
      const olderWrite = ctrl.applyNow("normal", null);
      const newerWrite = ctrl.saveFlag("own_seats", true);
      assert.equal(pending.length, 2);
      const reqOlder = nextPending();
      const reqNewer = nextPending();
      reqNewer.resolve({
        ok: true,
        result: { ...baseView, closed: true, own_seats: true },
      });
      await newerWrite;
      assert.equal(ctrl.currentView()?.own_seats, true);

      reqOlder.resolve({
        ok: true,
        result: { ...baseView, closed: false, own_seats: false },
      });
      await olderWrite;
      // Older write did not overwrite own_seats back to false; queued a reconciling hours.get
      assert.equal(ctrl.currentView()?.own_seats, true);
      assert.equal(pending.length, 1);
      assert.equal(pending[0]?.op, "hours.get");
      nextPending().resolve({
        ok: true,
        result: { ...baseView, closed: false, own_seats: true },
      });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(ctrl.currentView()?.closed, false);
      assert.equal(ctrl.currentView()?.own_seats, true);
    } finally {
      dom.restore();
    }
  });

  it("suppresses #1094 native title tooltip while open/hovered, refreshes stale waiting on open, and explains connected services when sources is null (P1-3, P1-4, P1-5)", async () => {
    const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
    try {
      let hideTipCalls = 0;
      let getCalls = 0;
      let backendView: Record<string, unknown> = {
        closed: true,
        until: null,
        why: "now",
        spans: [],
        own_seats: false,
        tell_others: false,
        seats: [],
        waiting: 0,
        waiting_long: [],
        ignored: [],
      };
      const page: Record<string, unknown> = { hoursPopoverOpen: false, line: "default" };
      const ctrl = createHoursController({
        page,
        ask: async (op: string) => {
          if (op === "hours.get") {
            getCalls += 1;
            return { ok: true, result: backendView };
          }
          return { ok: true, result: backendView };
        },
        showReceipt: () => {},
        closeOtherTopPopovers: () => {},
        hideUiTooltip: () => {
          hideTipCalls += 1;
        },
        openOpsHours: () => {},
      });

      ctrl.applyLocalHours({ closed: true, until: null, why: "now", rev: 1 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(getCalls, 1);

      const btn = dom.el("hours-btn");
      assert.ok(btn.getAttribute("title") !== null && btn.getAttribute("title") !== "");

      // P1-5: When view.sources === null, own_seats card explicitly explains connected services / scheduled sources
      const ownSeatsCard = dom.el("ops-hours-panel").querySelector('[data-hours-flag="own_seats"]');
      assert.ok(ownSeatsCard !== null);
      const ownSeatsText = ownSeatsCard
        .querySelectorAll("span")
        .map((n) => n.textContent)
        .join(" ");
      assert.match(ownSeatsText, /connected services/i);

      // P1-3: While custom tooltip holds data-ui-tip on hover, renderHeaderButton updates data-ui-tip without re-adding native title
      btn.dataset["uiTip"] = btn.getAttribute("title") ?? "";
      btn.removeAttribute("title");
      ctrl.renderHeaderButton();
      assert.equal(btn.getAttribute("title"), null);
      assert.ok((btn.dataset["uiTip"] ?? "").length > 0);

      // P1-4: Queue grows (waiting & waiting_long) while rev stays 1 -> opening popover refreshes!
      backendView = {
        ...backendView,
        waiting: 3,
        waiting_long: [{ line: "default", seat: "worker", count: 1 }],
      };
      ctrl.togglePopover();
      assert.equal(hideTipCalls, 1);
      assert.equal(
        btn.getAttribute("title"),
        null,
        "native title must stay stripped while popover is open",
      );
      assert.ok((btn.dataset["uiTip"] ?? "").length > 0);
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(
        getCalls,
        2,
        "opening #hours-popover must refresh waiting/waiting_long even when rev did not change",
      );
      const popText = dom.textOf(dom.el("hours-popover"));
      assert.match(popText, /3 messages waiting while closed/);
      assert.match(popText, /Waiting >7d: default:worker \(1\)/);

      // Closing popover with restoreFocus calls hideUiTooltip, restores native title, and focuses #hours-btn
      ctrl.closePopover({ restoreFocus: true });
      assert.equal(hideTipCalls, 2);
      assert.equal(btn.dataset["uiTip"], undefined);
      assert.ok(btn.getAttribute("title") !== null && btn.getAttribute("title") !== "");
      assert.equal(dom.activeElement(), btn);
    } finally {
      dom.restore();
    }
  });

  it("keeps controls visible and displays the error on not_allowed writes, while hiding only on unknown_op/not_listed", async () => {
    assert.equal(isHoursUnsupportedError("unknown_op"), true);
    assert.equal(isHoursUnsupportedError("not_listed"), true);
    assert.equal(isHoursUnsupportedError("not_allowed"), false);

    const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
    try {
      const baseView = {
        closed: false,
        until: null,
        why: null,
        spans: [{ days: ["mon", "tue", "wed", "thu", "fri"], from: "22:00", to: "08:00" }],
        own_seats: false,
        tell_others: false,
        seats: [],
        waiting: 0,
        waiting_long: [],
        ignored: [],
      };
      let failCode = "not_allowed";
      let failMsg = "cannot read the process table right now";
      const page: Record<string, unknown> = { hoursPopoverOpen: true, line: "default" };
      const ctrl = createHoursController({
        page,
        ask: async (op: string) => {
          if (op === "hours.get") {
            if (failCode === "not_listed") {
              return { ok: false, error: { code: "not_listed", message: "not listed" } };
            }
            return { ok: true, result: baseView };
          }
          return { ok: false, error: { code: failCode, message: failMsg } };
        },
        showReceipt: () => {},
        closeOtherTopPopovers: () => {},
        openOpsHours: () => {},
      });

      ctrl.applyLocalHours({ closed: false, until: null, why: null, rev: 1 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(ctrl.isSupported(), true);

      // 1. hours.now returns not_allowed -> controls stay visible and popover shows error
      await ctrl.applyNow("closed", null);
      assert.equal(ctrl.isSupported(), true);
      assert.equal(dom.el("hours-btn").hidden, false);
      assert.equal(dom.el("hours-popover").hidden, false);
      assert.equal(dom.el("ops-hours-panel").hidden, false);
      assert.match(dom.textOf(dom.el("hours-popover")), /cannot read the process table right now/);

      // 2. hours.set (spans, flag, seat) returns not_allowed -> controls stay visible and Ops shows error
      await ctrl.saveComputerSpans([{ days: ["mon"], from: "22:00", to: "08:00" }]);
      assert.equal(ctrl.isSupported(), true);
      assert.equal(dom.el("ops-hours-panel").hidden, false);
      assert.match(
        dom.textOf(dom.el("ops-hours-panel")),
        /cannot read the process table right now/,
      );

      failMsg = "hours.set refused by local guard";
      await ctrl.saveFlag("own_seats", true);
      assert.equal(ctrl.isSupported(), true);
      assert.match(dom.textOf(dom.el("ops-hours-panel")), /hours\.set refused by local guard/);

      // 3. not_listed on hours.get hides all controls silently (0.6.x compat)
      failCode = "not_listed";
      await ctrl.refresh(2);
      assert.equal(ctrl.isSupported(), false);
      assert.equal(dom.el("hours-btn").hidden, true);
      assert.equal(dom.el("hours-popover").hidden, true);
      assert.equal(dom.el("ops-hours-panel").hidden, true);
    } finally {
      dom.restore();
    }
  });

  it("prefers the newer local.follow summary over a stale view when hours.get fails for a newer rev", async () => {
    const nowMs = new Date(2026, 11, 30, 10, 0, 0).getTime();
    const untilIso = new Date(2026, 11, 30, 18, 0, 0).toISOString();

    const oldOpenView = normalizeHoursView({
      closed: false,
      until: null,
      why: null,
      spans: [],
      own_seats: false,
      tell_others: false,
      seats: [],
      waiting: 0,
      waiting_long: [],
      ignored: [],
    });
    assert.ok(oldOpenView !== null);

    // Pure helper check: summary at rev 3 (closed) beats view from rev 2 (open)
    const hdr = formatHoursHeaderState(
      { closed: true, until: untilIso, why: "now", rev: 3 },
      oldOpenView,
      nowMs,
      2,
    );
    assert.equal(hdr.elevated, true);
    assert.equal(hdr.tone, "closed");
    assert.match(hdr.label, /^Closed · until /);
    assert.match(hdr.title, /^Not taking work until /);

    // Controller check: rev 2 loads open, then rev 3 pushes closed and hours.get fails
    const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
    try {
      let failGet = false;
      const page: Record<string, unknown> = { hoursPopoverOpen: false, line: "default" };
      const ctrl = createHoursController({
        page,
        now: () => nowMs,
        ask: async (op: string) => {
          if (op === "hours.get") {
            if (failGet) {
              return { ok: false, error: { code: "transient", message: "daemon busy" } };
            }
            return { ok: true, result: oldOpenView };
          }
          return { ok: true, result: oldOpenView };
        },
        showReceipt: () => {},
        closeOtherTopPopovers: () => {},
        openOpsHours: () => {},
      });

      ctrl.applyLocalHours({ closed: false, until: null, why: null, rev: 2 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(dom.el("hours-btn").getAttribute("aria-label"), "Work hours: taking work");

      // Advance local.follow to rev 3 (closed) while hours.get fails
      failGet = true;
      ctrl.applyLocalHours({ closed: true, until: untilIso, why: "now", rev: 3 });
      await new Promise((r) => setTimeout(r, 0));

      assert.match(
        dom.el("hours-btn").getAttribute("aria-label") ?? "",
        /^Not taking work until /,
        "header button must reflect newer rev=3 summary rather than stale rev=2 view",
      );
      assert.equal(dom.el("hours-btn").className.includes("is-closed"), true);

      // Opening popover must show Closed state from summary + error, never stale "Taking work"
      ctrl.togglePopover();
      await new Promise((r) => setTimeout(r, 0));
      const popText = dom.textOf(dom.el("hours-popover"));
      assert.match(popText, /Not taking work until /);
      assert.match(popText, /daemon busy/);
      assert.equal(popText.includes("Taking work at all hours"), false);

      // Ops header badge also reflects newer Closed state
      assert.match(dom.textOf(dom.el("ops-hours-panel")), /Closed · until /);
    } finally {
      dom.restore();
    }
  });

  it("excludes already-configured seats from Add seat override and hides Add when all seats have overrides", async () => {
    const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
    try {
      const calls: { op: string; params: Record<string, unknown> }[] = [];
      let seats: Record<string, unknown>[] = [
        {
          line: "default",
          seat: "alpha",
          closed: false,
          until: null,
          spans: [{ days: ["mon"], from: "22:00", to: "08:00" }],
        },
      ];
      const makeView = () => ({
        closed: false,
        until: null,
        why: null,
        spans: [],
        own_seats: false,
        tell_others: false,
        seats,
        waiting: 0,
        waiting_long: [],
        ignored: [],
      });
      const ctrl = createHoursController({
        page: { hoursPopoverOpen: false, line: "default" },
        ask: async (op: string, params?: Record<string, unknown>) => {
          calls.push({ op, params: params ?? {} });
          return { ok: true, result: makeView() };
        },
        showReceipt: () => {},
        closeOtherTopPopovers: () => {},
        openOpsHours: () => {},
        listLocalSeats: () => [
          { line: "default", seat: "alpha" },
          { line: "default", seat: "beta" },
        ],
      });

      ctrl.applyLocalHours({ closed: false, until: null, why: null, rev: 1 });
      await new Promise((r) => setTimeout(r, 0));

      // Clicking Add seat override offers ONLY default:beta (excludes existing default:alpha)
      const addBtn = dom.el("hours-add-seat-btn");
      addBtn.listeners["click"]?.[0]?.({});
      const select = dom.el("hours-seat-select");
      const optionValues = select.querySelectorAll("option").map((o) => o.value);
      assert.deepEqual(optionValues, ["default:beta"]);

      // Defense: saveSeatSpans with isNew=true refuses to silently replace existing default:alpha
      const prevCalls = calls.length;
      await ctrl.saveSeatSpans(
        "default",
        "alpha",
        [{ days: ["tue"], from: "20:00", to: "06:00" }],
        { isNew: true },
      );
      assert.equal(
        calls.length,
        prevCalls,
        "must not send hours.set for an already-configured seat",
      );
      assert.match(dom.textOf(dom.el("ops-hours-panel")), /already has hours of its own/);

      // When ALL local seats have overrides: Add button disappears and clear guidance is shown
      seats = [
        ...seats,
        {
          line: "default",
          seat: "beta",
          closed: false,
          until: null,
          spans: [{ days: ["sat", "sun"], from: "00:00", to: "23:59" }],
        },
      ];
      ctrl.applyLocalHours({ closed: false, until: null, why: null, rev: 2 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(dom.el("ops-hours-panel").querySelector("#hours-add-seat-btn"), null);
      assert.equal(dom.el("ops-hours-panel").querySelector("#hours-seat-editor"), null);
      assert.ok(
        dom.el("ops-hours-panel").querySelector('[data-hours-all-seats-configured="true"]') !==
          null,
      );
    } finally {
      dom.restore();
    }
  });

  it("uses the actual boolean sources value for local seat closed banners, ignores it for elsewhere/foreign seats, and resets to null when view is stale (#1297)", async () => {
    const nowMs = Date.parse("2026-12-30T10:00:00.000Z");

    // 1. Local seat (!isForeign && !elsewhere): all 4 (others_only, sourcesHeld) combinations
    const othersAndSourcesWait = formatSeatClosedBanner(
      { until: null, others_only: true },
      false,
      nowMs,
      false,
      true,
    );
    assert.match(
      othersAndSourcesWait.detail,
      /other users, scheduled tasks, and connected services wait/i,
    );
    assert.match(
      othersAndSourcesWait.detail,
      /Your own seats and what you write yourself go through/i,
    );

    const allWait = formatSeatClosedBanner(
      { until: null, others_only: false },
      false,
      nowMs,
      false,
      true,
    );
    assert.match(
      allWait.detail,
      /other users, your own seats, scheduled tasks, and connected services wait/i,
    );

    const seatsWaitSourcesGo = formatSeatClosedBanner(
      { until: null, others_only: false },
      false,
      nowMs,
      false,
      false,
    );
    assert.match(seatsWaitSourcesGo.detail, /Other users' and your own seats' messages wait/i);
    assert.match(
      seatsWaitSourcesGo.detail,
      /Scheduled tasks, connected services, and what you write yourself go through/i,
    );

    const onlyOthersWait = formatSeatClosedBanner(
      { until: null, others_only: true },
      false,
      nowMs,
      false,
      false,
    );
    assert.equal(
      onlyOthersWait.detail,
      "Other users' messages wait. What you write yourself goes through as usual.",
    );

    // 2. Pre-#1296 (`sourcesHeld: null`): others_only:false holds sources too; others_only:true does not
    const preSplitHeld = formatSeatClosedBanner(
      { until: null, others_only: false },
      false,
      nowMs,
      false,
      null,
    );
    assert.match(preSplitHeld.detail, /scheduled tasks, and connected services wait/i);
    const preSplitOthersOnly = formatSeatClosedBanner(
      { until: null, others_only: true },
      false,
      nowMs,
      false,
      null,
    );
    assert.equal(/connected services/i.test(preSplitOthersOnly.detail), false);

    // 3. Own remote seat (`elsewhere: true`) and foreign seat (`isForeign: true`): never claim to know `sources`
    for (const sourcesVal of [true, false, null] as const) {
      const remoteOthers = formatSeatClosedBanner(
        { until: null, others_only: true },
        false,
        nowMs,
        true,
        sourcesVal,
      );
      assert.equal(/connected services|scheduled tasks/i.test(remoteOthers.detail), false);
      const remoteOwn = formatSeatClosedBanner(
        { until: null, others_only: false },
        false,
        nowMs,
        true,
        sourcesVal,
      );
      assert.equal(/connected services|scheduled tasks/i.test(remoteOwn.detail), false);
      const foreign = formatSeatClosedBanner(
        { until: null, others_only: false },
        true,
        nowMs,
        true,
        sourcesVal,
      );
      assert.equal(/connected services|scheduled tasks/i.test(foreign.detail), false);
    }

    // 4. Controller `hoursSourcesHeld()` tracks boolean `sources`, fires `onViewChange`, and returns `null` when stale or pre-#1296
    const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
    try {
      let viewChanges = 0;
      let failGet = false;
      let backendView: Record<string, unknown> = {
        closed: true,
        until: null,
        why: "now",
        spans: [],
        own_seats: false,
        sources: true,
        tell_others: false,
        seats: [],
        waiting: 0,
        waiting_long: [],
        ignored: [],
      };
      const ctrl = createHoursController({
        page: { hoursPopoverOpen: false, line: "default" },
        ask: async (op: string, params?: Record<string, unknown>) => {
          if (op === "hours.get") {
            if (failGet) return { ok: false, error: { code: "transient", message: "busy" } };
            return { ok: true, result: structuredClone(backendView) };
          }
          if (op === "hours.set") {
            if (params?.["sources"] !== undefined) {
              backendView = { ...backendView, sources: params["sources"] };
            }
            if (params?.["own_seats"] !== undefined) {
              // #1296: enabling own_seats can also return updated sources in the view
              backendView = {
                ...backendView,
                own_seats: params["own_seats"],
                sources: params["own_seats"] === true ? true : backendView["sources"],
              };
            }
            return { ok: true, result: structuredClone(backendView) };
          }
          return { ok: true, result: structuredClone(backendView) };
        },
        showReceipt: () => {},
        closeOtherTopPopovers: () => {},
        openOpsHours: () => {},
        onViewChange: () => {
          viewChanges += 1;
        },
      });

      assert.equal(ctrl.hoursSourcesHeld(), null);
      ctrl.applyLocalHours({ closed: true, until: null, why: "now", rev: 1 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(ctrl.hoursSourcesHeld(), true);
      assert.ok(viewChanges >= 1);
      const sourcesFlagCard = dom
        .el("ops-hours-panel")
        .querySelector('[data-hours-flag="sources"]');
      assert.ok(sourcesFlagCard !== null);
      assert.match(
        dom.textOf(sourcesFlagCard),
        /Goes along with your own seats until you set it here/,
      );

      const beforeToggle = viewChanges;
      await ctrl.saveFlag("sources", false);
      assert.equal(ctrl.hoursSourcesHeld(), false);
      assert.ok(viewChanges > beforeToggle);

      // Enabling own_seats returns sources: true -> hoursSourcesHeld updates and notifies seat drawer immediately
      const beforeOwn = viewChanges;
      await ctrl.saveFlag("own_seats", true);
      assert.equal(ctrl.hoursSourcesHeld(), true);
      assert.ok(viewChanges > beforeOwn);

      // Stale view (rev advances to 2 while hours.get fails) -> hoursSourcesHeld returns null, not stale true
      failGet = true;
      ctrl.applyLocalHours({ closed: true, until: null, why: "now", rev: 2 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(ctrl.hoursSourcesHeld(), null);

      // Pre-#1296 backend without boolean sources -> hoursSourcesHeld returns null
      failGet = false;
      const { sources: _omit, ...pre1296 } = backendView;
      backendView = pre1296;
      ctrl.applyLocalHours({ closed: true, until: null, why: "now", rev: 3 });
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(ctrl.hoursSourcesHeld(), null);
    } finally {
      dom.restore();
    }
  });
});
