import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { uiAssets } from "../src/ui/assets.ts";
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
  isOvernightSpan,
  normalizeHoursView,
  parseLocalHoursSummary,
  parseSeatClosed,
  stillClosedSeatsAfterOpen,
  validateHoursSpans,
} from "../src/ui/page/work-hours.js";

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
  focus: () => void;
  scrollIntoView: () => void;
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
}

function installFakeDom(ids: string[]) {
  const byId = new Map<string, FakeEl>();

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
      title: "",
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
      focus: () => {},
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
});
