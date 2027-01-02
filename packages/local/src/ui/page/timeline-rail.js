// Thread timeline rail docked below the board canvas.

import { te } from "./canvas-shared.js";
import { keyedList } from "./dom.js";
import { iconEl } from "./icons.js";
import { visible } from "./text.js";
import {
  clock,
  deviceCoverage,
  formatAlsoToNote,
  isThreadRelevantToMe,
  rootOf,
  taskTreeSummary,
  threadOrder,
} from "./threads.js";
import { t as say } from "./words-board.js";

export const TIMELINE_SIZE_PREF_KEY = "batolin.ui.timelineSize";

/**
 * Computes the next timeline dock size state (`"normal" | "compact" | "expanded"`).
 * - `"toggle"`: single-click on `#tl-toggle-size` collapses to a single header bar (`"compact"`)
 *   from `"normal"` or `"expanded"`, and restores `"normal"` from `"compact"`.
 * - `"tall"`: visible `"Taller"` / `"Normal height"` button toggles `"expanded"` vs `"normal"`.
 * - `"dblclick"`: double-click on `.tl-head` shortcut toggles `"expanded"` vs `"normal"`.
 * - `"filter"`: clicking a filter button while collapsed opens `"normal"` so matching rows show.
 * @typedef {"normal" | "compact" | "expanded"} TimelineSize
 * @param {TimelineSize} current
 * @param {"toggle" | "tall" | "dblclick" | "filter"} action
 * @returns {TimelineSize}
 */
export function nextTimelineSize(current, action) {
  if (action === "toggle") return current === "compact" ? "normal" : "compact";
  if (action === "tall" || action === "dblclick") {
    return current === "expanded" ? "normal" : "expanded";
  }
  return current === "compact" ? "normal" : current;
}

/**
 * Normalizes a saved timeline dock size preference, defaulting strictly to `"compact"` when unset
 * or unrecognized (#917, #730).
 * @param {unknown} raw
 * @returns {TimelineSize}
 */
export function parseTimelineSizePref(raw) {
  if (raw === "normal" || raw === "expanded" || raw === "compact") return raw;
  return "compact";
}

/**
 * Synchronizes `#timeline-dock`, `#tl-body`, `#tl-toggle-size`, and optional `#tl-toggle-tall`
 * DOM attributes & labels with the active `TimelineSize`.
 * @param {Document} doc
 * @param {HTMLElement} dockEl
 * @param {HTMLElement} bodyEl
 * @param {HTMLElement} toggleBtn
 * @param {TimelineSize} size
 * @param {HTMLElement | null} [tallBtn]
 */
export function syncTimelineDockSize(doc, dockEl, bodyEl, toggleBtn, size, tallBtn = null) {
  const isCompact = size === "compact";
  const isExpanded = size === "expanded";
  dockEl.classList.toggle("is-compact", isCompact);
  dockEl.classList.toggle("is-expanded", isExpanded);
  bodyEl.hidden = isCompact;
  const label = isCompact ? say("tl.expandTimeline") : say("tl.collapseTimeline");
  toggleBtn.title = label;
  toggleBtn.setAttribute("aria-label", label);
  toggleBtn.setAttribute("aria-expanded", String(!isCompact));
  const icSlot =
    (typeof toggleBtn.querySelector === "function" ? toggleBtn.querySelector(".btn-ic") : null) ??
    toggleBtn.firstElementChild ??
    toggleBtn.children?.[0] ??
    null;
  if (icSlot !== null && icSlot !== undefined) {
    icSlot.replaceChildren(iconEl(doc, isCompact ? "chevron-up" : "chevron-down", { size: 13 }));
  }
  if (tallBtn !== null && tallBtn !== undefined) {
    const tallLabel = isExpanded ? say("tl.normalHeight") : say("tl.taller");
    tallBtn.title = isExpanded ? say("tl.restoreNormalHeight") : say("tl.switchTaller");
    tallBtn.setAttribute("aria-pressed", String(isExpanded));
    const textSlot =
      (typeof tallBtn.querySelector === "function" ? tallBtn.querySelector("span") : null) ??
      tallBtn.firstElementChild ??
      tallBtn.children?.[0] ??
      null;
    if (textSlot !== null && textSlot !== undefined) textSlot.textContent = tallLabel;
    else tallBtn.textContent = tallLabel;
  }
}

/**
 * Layer 3: Bottom Interactive Task Timeline Rail (Single-Line & Multi-Line Parallel mode).
 *
 * @param {{
 *   doc: Document,
 *   filtersEl: HTMLElement,
 *   covEl: HTMLElement,
 *   hintEl: HTMLElement,
 *   bodyEl: HTMLElement,
 *   objects: Map<string, Record<string, unknown>>,
 *   messages: Map<string, import("./threads.js").Envelope>,
 *   threads: Map<string, import("./threads.js").Thread>,
 *   localDevice: string,
 *   me: string,
 *   filter: "all" | "needs" | "mine",
 *   highlightedThread: string | null,
 *   selectedSeat: string | null,
 *   constellationMode: boolean,
 *   multiLineRows?: {
 *     line: string,
 *     summary: import("./threads.js").TaskTreeSummary,
 *     threads: Map<string, import("./threads.js").Thread>,
 *     objects: Map<string, Record<string, unknown>>,
 *   }[],
 *   onFilterChange: (f: "all" | "needs" | "mine") => void,
 *   onHighlightThread: (rootId: string | null) => void,
 *   onHoverThread?: (rootId: string | null) => void,
 *   onOpenThread: (threadId: string) => void,
 *   onInspectSeat: (seat: string) => void,
 *   onCloseThread: (rootId: string) => void,
 *   onJumpLineThread: (line: string, rootId: string) => void,
 * }} ctx
 */
export function renderTimelineRail(ctx) {
  const { doc, filtersEl, covEl, hintEl, bodyEl } = ctx;
  const isMulti = ctx.constellationMode && ctx.multiLineRows !== undefined;

  /** @type {{ key: string, line: string | null, summary: import("./threads.js").TaskTreeSummary, threads: Map<string, import("./threads.js").Thread>, objects: Map<string, Record<string, unknown>> }[]} */
  let entries;
  if (isMulti) {
    entries = (ctx.multiLineRows ?? []).map((r) => ({
      key: `${r.line}|${r.summary.root.id}`,
      line: r.line,
      summary: r.summary,
      threads: r.threads,
      objects: r.objects,
    }));
  } else {
    const allRoots = [...ctx.threads.values()].filter((t) => t.parent === null).sort(threadOrder);
    entries = allRoots
      .map((r) => taskTreeSummary(r.id, ctx.threads, ctx.objects))
      .filter((s) => s !== null)
      .map((summary) => ({
        key: summary.root.id,
        line: null,
        summary,
        threads: ctx.threads,
        objects: ctx.objects,
      }));
  }

  const countNeeds = entries.filter(
    (e) => e.summary.root.status === "needs_you" || e.summary.blockedSeats.length > 0,
  ).length;
  const countMine = entries.filter((e) =>
    isThreadRelevantToMe(e.summary.root, e.threads, ctx.me),
  ).length;

  const filterDefs = [
    {
      key: /** @type {const} */ ("all"),
      icon: "layers",
      label: isMulti ? say("rail.allLines") : say("triage.tabAll"),
      count: entries.length,
    },
    {
      key: /** @type {const} */ ("needs"),
      icon: "alert",
      label: say("tl.filterBlocked"),
      count: countNeeds,
    },
    {
      key: /** @type {const} */ ("mine"),
      icon: "person",
      label: say("tl.filterMine"),
      count: countMine,
    },
  ];

  keyedList(
    filtersEl,
    filterDefs,
    (d) => d.key,
    (d) => {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "tl-fbtn";
      b.title = say("tl.filterCountTitle", { label: d.label, count: d.count });
      b.setAttribute("aria-label", d.label);
      b.append(
        iconEl(doc, d.icon, { size: 11 }),
        te(doc, "span", String(d.count), { className: "tl-fcnt" }),
      );
      b.addEventListener("click", () => ctx.onFilterChange(d.key));
      return b;
    },
    (el, d) => {
      const node = /** @type {HTMLElement} */ (el);
      node.className = `tl-fbtn${ctx.filter === d.key ? " is-on" : ""}`;
      node.title = say("tl.filterCountTitle", { label: d.label, count: d.count });
      node.setAttribute("aria-label", d.label);
      const c = node.querySelector(".tl-fcnt");
      if (c !== null) c.textContent = String(d.count);
    },
  );

  const cov = deviceCoverage(ctx.objects.values(), ctx.localDevice);
  covEl.hidden = isMulti || !cov.partial;
  if (!isMulti && cov.partial) {
    covEl.replaceChildren(
      iconEl(doc, "server", { size: 11 }),
      te(doc, "span", `${cov.visibleDevices}/${cov.totalDevices}`),
    );
    covEl.title = visible(
      say("tl.partialCoverageTip", {
        local: cov.localDevice,
        remote: cov.remoteDevices.join(", "),
      }),
    );
  }

  const filtered = entries.filter((e) => {
    const s = e.summary;
    if (ctx.filter === "needs") return s.root.status === "needs_you" || s.blockedSeats.length > 0;
    if (ctx.filter === "mine") return isThreadRelevantToMe(s.root, e.threads, ctx.me);
    return true;
  });

  hintEl.replaceChildren();
  const hintsWrap = doc.createElement("span");
  hintsWrap.className = "tl-kbd-hints";
  const addKbd = (/** @type {string} */ k, /** @type {string} */ tip) => {
    const node = te(doc, "kbd", k);
    node.title = tip;
    hintsWrap.append(node);
  };
  if (isMulti) {
    addKbd("G", say("tl.kbdBackToLine"));
    addKbd("⌘K", say("tl.kbdQuickJump"));
  } else if (ctx.highlightedThread !== null) {
    addKbd("Esc", say("tl.kbdClearFilter"));
  } else {
    addKbd("P", say("tl.kbdPermLens"));
    addKbd("G", say("rail.allLines"));
    addKbd("⌘K", say("tl.kbdQuickJump"));
  }
  hintEl.append(hintsWrap);

  if (filtered.length === 0) {
    bodyEl.replaceChildren(te(doc, "div", say("tl.emptyFiltered"), { className: "tl-empty" }));
    return;
  }

  keyedList(
    bodyEl,
    filtered,
    (e) => e.key,
    () => {
      const row = doc.createElement("div");
      row.className = "tl-row";
      const meta = doc.createElement("div");
      meta.className = "tl-row-meta";
      const track = doc.createElement("div");
      track.className = "tl-track";
      row.append(meta, track);
      return row;
    },
    (node, entry) => {
      const s = entry.summary;
      const isHi =
        !isMulti &&
        (ctx.highlightedThread === s.root.id ||
          (ctx.highlightedThread !== null &&
            ctx.threads.has(ctx.highlightedThread) &&
            rootOf(ctx.threads, ctx.highlightedThread) === s.root.id));
      node.className = `tl-row st-${s.root.status}${isHi ? " is-hi" : ""}`;
      /** @type {HTMLElement} */ (node).onclick = () => {
        if (entry.line !== null) {
          ctx.onJumpLineThread(entry.line, s.root.id);
        } else {
          ctx.onHighlightThread(isHi ? null : s.root.id);
        }
      };
      /** @type {HTMLElement} */ (node).onmouseenter = () => {
        if (entry.line === null) ctx.onHoverThread?.(s.root.id);
      };
      /** @type {HTMLElement} */ (node).onmouseleave = () => {
        if (entry.line === null) ctx.onHoverThread?.(null);
      };

      const meta = /** @type {HTMLElement} */ (node.children[0]);
      const track = /** @type {HTMLElement} */ (node.children[1]);

      meta.replaceChildren();
      if (entry.line !== null) {
        meta.append(te(doc, "span", entry.line, { className: "tl-line-pill" }));
      }
      const stDot = doc.createElement("i");
      stDot.className = "tl-st-dot";
      meta.append(stDot);
      if (s.anchorSource !== null) {
        const aic = doc.createElement("span");
        aic.className = "tl-anchor-ic";
        aic.title = visible(say("tl.sourceTitle", { source: s.anchorSource }));
        aic.append(iconEl(doc, "source", { size: 12 }));
        meta.append(aic);
      }
      const ttl = te(doc, "span", s.root.title, { className: "tl-title" });
      ttl.title = visible(s.root.title);
      meta.append(ttl);

      if (s.totalChildren > 0) {
        const rp = doc.createElement("span");
        rp.className = `tl-rollup${s.blockedSeats.length > 0 ? " has-block" : ""}`;
        rp.textContent =
          s.blockedSeats.length > 0
            ? `${s.doneChildren}/${s.totalChildren} !`
            : `${s.doneChildren}/${s.totalChildren}`;
        rp.title = visible(
          s.blockedSeats.length > 0
            ? say("tl.subThreadsBlocked", {
                done: s.doneChildren,
                total: s.totalChildren,
                seats: s.blockedSeats.join(", "),
              })
            : say("tl.subThreads", {
                done: s.doneChildren,
                total: s.totalChildren,
              }),
        );
        meta.append(rp);
      }

      if (!isMulti) {
        const acts = doc.createElement("div");
        acts.className = "tl-row-acts";
        if (s.root.status !== "done") {
          const closeBtn = doc.createElement("button");
          closeBtn.type = "button";
          closeBtn.className = "ic-btn sm";
          closeBtn.title = say("tl.markDoneLocally");
          closeBtn.append(iconEl(doc, "check", { size: 12 }));
          closeBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            ctx.onCloseThread(s.root.id);
          });
          acts.append(closeBtn);
        }
        const openBtn = doc.createElement("button");
        openBtn.type = "button";
        openBtn.className = "ic-btn sm";
        openBtn.title = say("triage.openFullThread");
        openBtn.append(iconEl(doc, "external-arrow", { size: 11 }));
        openBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          ctx.onOpenThread(s.root.id);
        });
        acts.append(openBtn);
        meta.append(acts);
      }

      track.replaceChildren();
      for (let i = 0; i < s.events.length; i++) {
        const ev = /** @type {import("./threads.js").TimelineChip} */ (s.events[i]);
        if (i > 0) {
          const line = doc.createElement("span");
          line.className = "tl-connector";
          track.append(line);
        }
        const chip = doc.createElement("span");
        chip.className = `tl-node is-${ev.status}`;
        const evIcon =
          ev.status === "done"
            ? "check"
            : ev.status === "blocked"
              ? "alert"
              : ev.status === "working"
                ? "pulse"
                : "threads";
        chip.append(iconEl(doc, evIcon, { size: 11 }), te(doc, "span", `@${ev.label}`));
        chip.title = visible(`@${ev.seat} · ${clock(ev.ts)}`);
        chip.addEventListener("click", (e) => {
          e.stopPropagation();
          if (entry.line !== null) {
            ctx.onJumpLineThread(entry.line, s.root.id);
            return;
          }
          ctx.onHighlightThread(s.root.id);
          if (ctx.objects.has(ev.seat)) ctx.onInspectSeat(ev.seat);
          else ctx.onOpenThread(ev.threadId);
        });
        track.append(chip);
      }
      const alsoNote = formatAlsoToNote(s.alsoTo);
      if (alsoNote !== null) {
        const alsoEl = te(doc, "span", alsoNote.short, { className: "tl-also" });
        alsoEl.title = visible(alsoNote.full);
        alsoEl.setAttribute("data-also-to", alsoNote.seats.join(","));
        track.append(alsoEl);
      }
      track.append(te(doc, "span", clock(s.root.updated), { className: "tl-time" }));
    },
  );
}
