// Full-height borderless Vertical Line-Tab Rail (browser vertical-tab ergonomics: narrow noisy
// color-spine rest state, smooth hover peek expansion with edge-faded horizontal titles,
// pinned active/alert + smooth scrollable overflow zones, converged 90° orthogonal bus routing,
// shape-morphing FLIP flight, and card-deal pool expand/fold choreography).
// Pure DOM & SVG node construction — zero string-to-HTML, zero data: URLs, 100% CSP compliant.

import { svgEl, te } from "./canvas-shared.js";
import { MORANDI_HUE_KEYS, MORANDI_HUES } from "./graph.js";
import { prefersReducedMotion } from "./motion.js";
import { visible } from "./text.js";

/**
 * @typedef {{
 *   line: string,
 *   displayName?: string,
 *   hueKey: keyof typeof MORANDI_HUES,
 *   seatCount: number,
 *   workingCount: number,
 *   failedCount: number,
 *   blockedCount: number,
 *   waitCount: number,
 *   team: boolean,
 * }} RailLineEntry
 *
 * @typedef {{
 *   line: string,
 *   x: number,
 *   y: number,
 *   w: number,
 *   h: number,
 *   cx: number,
 *   cy: number,
 *   r: number,
 *   shape: "circle" | "strip",
 *   hueKey: keyof typeof MORANDI_HUES,
 * }} CapturedLineShape
 *
 * @typedef {{
 *   devices: string[],
 *   quotas: string[],
 *   hotQuotas: string[],
 *   nearQuotas: string[],
 * }} LineRelationSummary
 *
 * @typedef {{
 *   enclosures: Map<string, { x: number, y: number, w: number, h: number }>,
 *   pools: Map<string, { x: number, y: number, w: number, h: number }>,
 *   seats: Map<string, { x: number, y: number, w: number, h: number, label: string }>,
 *   scale: number,
 * }} PoolFlipSnapshot
 */

const PIN_SPLIT_THRESHOLD = 9;
const MAX_PINNED_TABS = 4;
const MAX_REST_BUS_LANES = 5;
const MAX_OVERFLOW_BUS_LANES = 4;
const PEEK_OPEN_DELAY_MS = 105;
const PEEK_CLOSE_DELAY_MS = 150;

/** @param {string | undefined} key */
function hueOf(key) {
  return MORANDI_HUES[/** @type {keyof typeof MORANDI_HUES} */ (key ?? "sky")] ?? MORANDI_HUES.sky;
}

/**
 * Builds an upright 2-character compact monogram for the narrow `40px` rest state
 * (works cleanly for both English multi-word names and CJK titles without sideways text).
 * @param {string} raw
 */
function compactMonogram(raw) {
  const clean = raw.trim();
  if (clean === "") return "··";
  // CJK: take first 2 visible glyphs
  if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(clean)) {
    return [...clean].slice(0, 2).join("");
  }
  const tokens = clean.split(/[\s\-_/]+/).filter((t) => t.length > 0);
  if (tokens.length >= 2) {
    const a = tokens[0]?.[0] ?? "";
    const b = tokens[1]?.[0] ?? "";
    return `${a}${b}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

/**
 * Computes shared physical devices and shared account quotas between two lines
 * from `sharedResourceGraph()` output.
 * @param {string} lineA
 * @param {string} lineB
 * @param {{ devices: import("./threads.js").SharedResourceNode[], quotas: import("./threads.js").SharedResourceNode[] }} resources
 * @returns {LineRelationSummary}
 */
export function computeLineRelation(lineA, lineB, resources) {
  /** @type {string[]} */
  const devices = [];
  /** @type {string[]} */
  const quotas = [];
  /** @type {string[]} */
  const hotQuotas = [];
  /** @type {string[]} */
  const nearQuotas = [];
  if (lineA === lineB) return { devices, quotas, hotQuotas, nearQuotas };

  for (const d of resources.devices) {
    const hasA = d.lines.some((l) => l.line === lineA);
    const hasB = d.lines.some((l) => l.line === lineB);
    if (hasA && hasB) devices.push(d.label);
  }
  for (const q of resources.quotas) {
    const hasA = q.lines.some((l) => l.line === lineA);
    const hasB = q.lines.some((l) => l.line === lineB);
    if (hasA && hasB) {
      quotas.push(q.label);
      if (q.level === "at") hotQuotas.push(q.label);
      else if (q.level === "near") nearQuotas.push(q.label);
    }
  }
  return { devices, quotas, hotQuotas, nearQuotas };
}

/**
 * Builds seamless SVG fine paper grain `<defs>` (zero blur, zero data URLs) for the vertical tabs.
 * @param {Document} doc
 * @param {string} prefix
 */
function buildRailGrainDefs(doc, prefix) {
  const defs = svgEl(doc, "defs", {});
  const flt = svgEl(doc, "filter", {
    id: `${prefix}-grain-flt`,
    x: "0%",
    y: "0%",
    width: "100%",
    height: "100%",
    "color-interpolation-filters": "sRGB",
  });
  flt.append(
    svgEl(doc, "feTurbulence", {
      type: "fractalNoise",
      baseFrequency: "0.94",
      numOctaves: "2",
      seed: "11",
      stitchTiles: "stitch",
      result: "noise",
    }),
    svgEl(doc, "feColorMatrix", {
      type: "saturate",
      values: "0",
      in: "noise",
      result: "mono",
    }),
  );
  const transfer = svgEl(doc, "feComponentTransfer", { in: "mono", result: "grain" });
  for (const tag of ["feFuncR", "feFuncG", "feFuncB"]) {
    transfer.append(svgEl(doc, tag, { type: "linear", slope: "2.35", intercept: "-0.675" }));
  }
  transfer.append(svgEl(doc, "feFuncA", { type: "linear", slope: "0", intercept: "1" }));
  flt.append(transfer);

  const pat = svgEl(doc, "pattern", {
    id: `${prefix}-grain-pat`,
    patternUnits: "userSpaceOnUse",
    width: 140,
    height: 140,
  });
  pat.append(
    svgEl(doc, "rect", {
      x: 0,
      y: 0,
      width: 140,
      height: 140,
      fill: "#808080",
      filter: `url(#${prefix}-grain-flt)`,
    }),
  );
  defs.append(flt, pat);
  return defs;
}

/**
 * Builds a borderless, noise-textured vertical tab surface SVG.
 * @param {Document} doc
 * @param {RailLineEntry} entry
 * @param {boolean} isCurrent
 * @param {number} idx
 * @param {string} grainPatId
 */
function buildNoisySpineSvg(doc, entry, isCurrent, idx, grainPatId) {
  const hue = hueOf(entry.hueKey);
  const uid = `lr-sp-${idx}-${entry.hueKey}`;

  const svg = svgEl(doc, "svg", {
    class: "lr-spine-svg",
    viewBox: "0 0 100 100",
    preserveAspectRatio: "none",
    "aria-hidden": "true",
  });

  const defs = svgEl(doc, "defs", {});
  const grad = svgEl(doc, "linearGradient", {
    id: `${uid}-g`,
    x1: "0%",
    y1: "0%",
    x2: "100%",
    y2: "100%",
  });
  grad.append(
    svgEl(doc, "stop", { offset: "0%", "stop-color": hue.fillA }),
    svgEl(doc, "stop", { offset: "52%", "stop-color": hue.fillMid }),
    svgEl(doc, "stop", { offset: "100%", "stop-color": hue.fillB }),
  );
  const mist = svgEl(doc, "radialGradient", {
    id: `${uid}-m`,
    cx: "22%",
    cy: "18%",
    r: "78%",
  });
  mist.append(
    svgEl(doc, "stop", {
      offset: "0%",
      "stop-color": hue.mist,
      "stop-opacity": isCurrent ? "0.62" : "0.78",
    }),
    svgEl(doc, "stop", { offset: "100%", "stop-color": hue.mist, "stop-opacity": "0" }),
  );
  const depth = svgEl(doc, "radialGradient", {
    id: `${uid}-d`,
    cx: "86%",
    cy: "86%",
    r: "74%",
  });
  depth.append(
    svgEl(doc, "stop", {
      offset: "0%",
      "stop-color": hue.depth,
      "stop-opacity": isCurrent ? "0.52" : "0.34",
    }),
    svgEl(doc, "stop", { offset: "100%", "stop-color": hue.depth, "stop-opacity": "0" }),
  );
  defs.append(grad, mist, depth);
  svg.append(defs);

  svg.append(
    svgEl(doc, "rect", { x: 0, y: 0, width: 100, height: 100, fill: `url(#${uid}-g)` }),
    svgEl(doc, "rect", { x: 0, y: 0, width: 100, height: 100, fill: `url(#${uid}-m)` }),
    svgEl(doc, "rect", { x: 0, y: 0, width: 100, height: 100, fill: `url(#${uid}-d)` }),
    svgEl(doc, "rect", {
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      fill: `url(#${grainPatId})`,
      class: "lr-spine-grain",
    }),
  );

  return svg;
}

/**
 * Builds a crisp 90° orthogonal bus path with micro-fillet (`2.5px`) corners.
 * @param {number} xStartA
 * @param {number} xStartB
 * @param {number} yA
 * @param {number} yB
 * @param {number} laneX
 */
function buildOrthogonalBusD(xStartA, xStartB, yA, yB, laneX) {
  const dy = yB - yA;
  const dir = dy >= 0 ? 1 : -1;
  const r = Math.min(2.6, Math.abs(dy) / 2, Math.max(0.5, laneX - Math.max(xStartA, xStartB) - 1));
  const lx = Number(laneX.toFixed(1));
  const xa = Number(xStartA.toFixed(1));
  const xb = Number(xStartB.toFixed(1));
  const ya = Number(yA.toFixed(1));
  const yb = Number(yB.toFixed(1));
  return [
    `M ${xa} ${ya}`,
    `L ${(lx - r).toFixed(1)} ${ya}`,
    `Q ${lx} ${ya} ${lx} ${(ya + dir * r).toFixed(1)}`,
    `L ${lx} ${(yb - dir * r).toFixed(1)}`,
    `Q ${lx} ${yb} ${(lx - r).toFixed(1)} ${yb}`,
    `L ${xb} ${yb}`,
  ].join(" ");
}

/**
 * @typedef {{
 *   lastLine: string | null,
 *   lastHovered: string | null,
 *   busPaths: Map<string, SVGElement>,
 *   isPeeking: boolean,
 *   openTimer: ReturnType<typeof setTimeout> | null,
 *   closeTimer: ReturnType<typeof setTimeout> | null,
 *   scrollTop: number,
 *   boundPeekListeners: boolean,
 *   recalcBus: (() => void) | null,
 *   onClearHover: (() => void) | null,
 *   resizeObs: ResizeObserver | null,
 * }} RailRuntime
 */

/** @type {WeakMap<HTMLElement, RailRuntime>} */
const railRuntimeMap = new WeakMap();

/**
 * Immediately collapses any active hover-peek expansion and cancels pending dwell timers
 * (e.g. when pinching back to `All lines` while the pointer is still over the rail).
 * @param {HTMLElement | null} railEl
 */
export function resetRailPeek(railEl) {
  if (railEl === null) return;
  const rt = railRuntimeMap.get(railEl);
  if (rt !== undefined) {
    if (rt.openTimer !== null) {
      clearTimeout(rt.openTimer);
      rt.openTimer = null;
    }
    if (rt.closeTimer !== null) {
      clearTimeout(rt.closeTimer);
      rt.closeTimer = null;
    }
    rt.isPeeking = false;
    rt.lastHovered = null;
    rt.onClearHover?.();
  }
  railEl.classList.remove("is-peek");
}

/**
 * Renders the full-height borderless Vertical Line-Tab Rail with browser vertical-tab ergonomics:
 * - Rest state: `40px` full-height borderless noisy color strips (upright 2-char monogram + count)
 *   + converged 90° orthogonal blueprint bus lines on the right gutter.
 * - Hover peek state: entire column smoothly expands as a floating overlay (`204px`, zero Factory
 *   shift) revealing edge-faded full horizontal titles, live counts, and inline relation subtitles.
 * - Many lines (> 8): splits into a fixed top Pinned zone (current + alert lines) and a smooth
 *   edge-feathered Scrollable zone so 20–40+ lines never overflow or clip.
 *
 * @param {{
 *   doc: Document,
 *   railEl: HTMLElement,
 *   popoverEl: HTMLElement | null,
 *   currentLine: string | null,
 *   lines: RailLineEntry[],
 *   resources: { devices: import("./threads.js").SharedResourceNode[], quotas: import("./threads.js").SharedResourceNode[] },
 *   expandedAll: boolean,
 *   animateBus?: boolean,
 *   onToggleExpandedAll: () => void,
 *   onSelectLine: (line: string, dir: -1 | 0 | 1) => void,
 *   onBackToAllLines: () => void,
 *   onHoverLine: (line: string | null, sharedDevices: string[], sharedQuotas: string[]) => void,
 * }} ctx
 */
export function renderLineRail(ctx) {
  const { doc, railEl, popoverEl, currentLine, lines, resources } = ctx;
  if (popoverEl !== null) {
    popoverEl.hidden = true;
    popoverEl.classList.remove("is-open");
  }
  if (lines.length < 2 || currentLine === null) {
    resetRailPeek(railEl);
    railEl.hidden = true;
    railEl.classList.remove("is-many-lines");
    railEl.dataset["railSig"] = "";
    return;
  }

  let rt = railRuntimeMap.get(railEl);
  if (rt === undefined) {
    rt = {
      lastLine: null,
      lastHovered: null,
      busPaths: new Map(),
      isPeeking: false,
      openTimer: null,
      closeTimer: null,
      scrollTop: 0,
      boundPeekListeners: false,
      recalcBus: null,
      onClearHover: null,
      resizeObs: null,
    };
    railRuntimeMap.set(railEl, rt);
  }

  const runtime = rt;

  const setPeeking = (/** @type {boolean} */ on) => {
    if (runtime.openTimer !== null) {
      clearTimeout(runtime.openTimer);
      runtime.openTimer = null;
    }
    if (runtime.closeTimer !== null) {
      clearTimeout(runtime.closeTimer);
      runtime.closeTimer = null;
    }
    if (runtime.isPeeking === on) return;
    runtime.isPeeking = on;
    railEl.classList.toggle("is-peek", on);
    // Re-sync 90° orthogonal bus edge coordinates as tabs expand or collapse
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => runtime.recalcBus?.());
      setTimeout(() => runtime.recalcBus?.(), 240);
    }
  };

  if (!runtime.boundPeekListeners) {
    runtime.boundPeekListeners = true;
    railEl.addEventListener("pointerenter", (ev) => {
      if (ev.pointerType === "touch") return;
      if (runtime.closeTimer !== null) {
        clearTimeout(runtime.closeTimer);
        runtime.closeTimer = null;
      }
      if (runtime.isPeeking || runtime.openTimer !== null) return;
      runtime.openTimer = setTimeout(() => {
        runtime.openTimer = null;
        setPeeking(true);
      }, PEEK_OPEN_DELAY_MS);
    });
    railEl.addEventListener("pointerleave", () => {
      runtime.onClearHover?.();
      if (runtime.openTimer !== null) {
        clearTimeout(runtime.openTimer);
        runtime.openTimer = null;
      }
      if (runtime.closeTimer !== null) clearTimeout(runtime.closeTimer);
      runtime.closeTimer = setTimeout(() => {
        runtime.closeTimer = null;
        setPeeking(false);
      }, PEEK_CLOSE_DELAY_MS);
    });
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => {
        if (!railEl.hidden) runtime.recalcBus?.();
      });
      ro.observe(railEl);
      runtime.resizeObs = ro;
    }
    railEl.addEventListener("focusin", () => setPeeking(true));
    railEl.addEventListener("focusout", (ev) => {
      const next = /** @type {Node | null} */ (ev.relatedTarget);
      if (next !== null && railEl.contains(next)) return;
      setPeeking(false);
    });
  }

  // Partition into Pinned (top) + Scrollable (bottom) ONLY when > 8 lines so typical 2-8 line
  // workspaces keep a single uninterrupted full-height column with stable click positions.
  const useTwoZone = lines.length >= PIN_SPLIT_THRESHOLD;
  /** @type {RailLineEntry[]} */
  let pinnedLines = [];
  /** @type {RailLineEntry[]} */
  let scrollLines = lines;

  if (useTwoZone) {
    /** @type {Set<string>} */
    const pinSet = new Set([currentLine]);
    for (const item of lines) {
      if (pinSet.size >= MAX_PINNED_TABS) break;
      if (item.failedCount > 0 || item.blockedCount > 0 || item.waitCount > 0) {
        pinSet.add(item.line);
      }
    }
    pinnedLines = lines.filter((x) => pinSet.has(x.line));
    scrollLines = lines.filter((x) => !pinSet.has(x.line));
  }

  const orderedAll = [...pinnedLines, ...scrollLines];
  const relSig = orderedAll
    .map((x) => {
      const r = computeLineRelation(currentLine, x.line, resources);
      return `${x.line}:${x.displayName ?? ""}:${x.hueKey}:${x.seatCount}:${x.workingCount}:${x.failedCount}:${x.blockedCount}:${r.devices.join(",")}:${r.quotas.join(",")}:${r.hotQuotas.join(",")}`;
    })
    .join("|");
  const sig = `${currentLine}|${useTwoZone ? "2z" : "1z"}|${pinnedLines.length}|${relSig}`;

  const lineChanged = runtime.lastLine !== currentLine;
  const shouldAnimateBus = Boolean(ctx.animateBus) || lineChanged;

  railEl.hidden = false;
  railEl.classList.toggle("is-many-lines", useTwoZone);
  if (railEl.dataset["railSig"] === sig && !ctx.animateBus) {
    return;
  }
  railEl.dataset["railSig"] = sig;
  runtime.lastLine = currentLine;

  // Preserve scroll offset across updates
  const prevScrollEl = railEl.querySelector(".lr-scroll-zone");
  if (prevScrollEl !== null) runtime.scrollTop = prevScrollEl.scrollTop;

  railEl.replaceChildren();

  // 1. Shared SVG grain defs (referenced by every borderless vertical tab)
  const defsSvg = svgEl(doc, "svg", {
    class: "lr-defs-svg",
    width: 1,
    height: 1,
    "aria-hidden": "true",
    focusable: "false",
  });
  defsSvg.append(buildRailGrainDefs(doc, "lr"));
  railEl.append(defsSvg);

  // 2. Top "All lines" constellation return tab (expands cleanly into "All lines  G" on peek)
  const head = doc.createElement("div");
  head.className = "lr-head";
  const allBtn = doc.createElement("button");
  allBtn.type = "button";
  allBtn.className = "lr-all-btn";
  allBtn.title = "All lines overview (G or pinch out)";
  allBtn.setAttribute("aria-label", "Return to All lines overview");
  const allSvg = svgEl(doc, "svg", {
    class: "lr-all-ic",
    width: 15,
    height: 15,
    viewBox: "0 0 16 16",
    "aria-hidden": "true",
  });
  allSvg.append(
    svgEl(doc, "circle", { cx: 4.5, cy: 4.5, r: 2, fill: "currentColor" }),
    svgEl(doc, "circle", { cx: 11.5, cy: 4.5, r: 1.75, fill: "currentColor", opacity: "0.52" }),
    svgEl(doc, "circle", { cx: 4.5, cy: 11.5, r: 1.75, fill: "currentColor", opacity: "0.52" }),
    svgEl(doc, "circle", { cx: 11.5, cy: 11.5, r: 2, fill: "currentColor" }),
  );
  const allLabel = te(doc, "span", "All lines", { className: "lr-all-label" });
  const allMeta = te(doc, "span", `${lines.length}`, { className: "lr-all-cnt" });
  allBtn.append(allSvg, allLabel, allMeta);
  allBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setPeeking(false);
    ctx.onHoverLine(null, [], []);
    ctx.onBackToAllLines();
  });
  head.append(allBtn);
  railEl.append(head);

  // 3. Body container holding optional Pinned Zone + Scrollable Stack + 90° Orthogonal Bus Overlay
  const body = doc.createElement("div");
  body.className = "lr-body";

  const busSvg = svgEl(doc, "svg", {
    class: "lr-bus-svg",
    "aria-hidden": "true",
  });
  body.append(busSvg);

  /** @type {Map<string, HTMLButtonElement>} */
  const btnByLine = new Map();
  /** @type {Map<string, LineRelationSummary>} */
  const relByLine = new Map();

  const clearHover = () => {
    runtime.lastHovered = null;
    const esc = (/** @type {string} */ s) =>
      typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(s) : s;
    for (const [ln, pathEl] of runtime.busPaths) {
      pathEl.classList.remove("is-hi", "is-dim");
      const term = busSvg.querySelector(`[data-bus-term="${esc(ln)}"]`);
      term?.classList.remove("is-hi", "is-dim");
    }
    ctx.onHoverLine(null, [], []);
  };
  runtime.onClearHover = clearHover;

  /**
   * @param {RailLineEntry} item
   * @param {LineRelationSummary} rel
   * @param {boolean} isCur
   */
  const onEnterTab = (item, rel, isCur) => {
    runtime.lastHovered = item.line;
    // Dynamically route hovered line's orthogonal bus trace even if converged out at rest
    if (!isCur && !runtime.busPaths.has(item.line)) {
      runtime.recalcBus?.();
    }
    for (const [ln, pathEl] of runtime.busPaths) {
      const hit = !isCur && ln === item.line;
      pathEl.classList.toggle("is-hi", hit);
      pathEl.classList.toggle("is-dim", !isCur && !hit);
      const term = busSvg.querySelector(`[data-bus-term="${CSS.escape(ln)}"]`);
      term?.classList.toggle("is-hi", hit);
      term?.classList.toggle("is-dim", !isCur && !hit);
    }
    ctx.onHoverLine(item.line, isCur ? [] : rel.devices, isCur ? [] : rel.quotas);
  };

  /**
   * Builds a single borderless noisy vertical tab button (collapsed monogram ↔ peek full row).
   * @param {RailLineEntry} item
   * @param {number} idx
   * @param {boolean} stretchFlex
   */
  const createTabButton = (item, idx, stretchFlex) => {
    const isCur = item.line === currentLine;
    const rel = computeLineRelation(currentLine, item.line, resources);
    relByLine.set(item.line, rel);
    const hasRel = isCur || rel.devices.length > 0 || rel.quotas.length > 0;
    const hue = hueOf(item.hueKey);
    const labelText = visible(item.displayName ?? item.line);

    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = [
      "lr-item",
      isCur ? "is-current" : "",
      !hasRel ? "is-unrelated" : "",
      item.workingCount > 0 ? "is-working" : "",
      item.failedCount > 0 ? "has-fail" : item.blockedCount > 0 ? "has-warn" : "",
    ]
      .filter(Boolean)
      .join(" ");

    if (stretchFlex) {
      const weight = (1 + Math.log2(1 + item.seatCount) * 0.2 + (isCur ? 0.22 : 0)).toFixed(2);
      btn.style.flex = `${weight} 1 0`;
    }
    btn.style.setProperty("--lr-accent", hue.orbit);
    btn.style.setProperty("--lr-ink", hue.hi);
    btn.dataset["railLine"] = item.line;
    btn.dataset["railHue"] = item.hueKey;
    if (labelText.length > 16) btn.title = labelText;
    btn.setAttribute("aria-label", labelText);
    btn.setAttribute("aria-current", isCur ? "true" : "false");

    // Borderless noisy watercolor wash
    btn.append(buildNoisySpineSvg(doc, item, isCur, idx, "lr-grain-pat"));

    // Active / working left edge stripe
    const edgeBar = doc.createElement("span");
    edgeBar.className = "lr-spine-edge";
    edgeBar.setAttribute("aria-hidden", "true");
    btn.append(edgeBar);

    // Collapsed upright compact face (2-char monogram + seat count — ZERO sideways text)
    const compactFace = doc.createElement("span");
    compactFace.className = "lr-compact-face";
    compactFace.append(
      te(doc, "span", compactMonogram(labelText), { className: "lr-mono-code" }),
      te(doc, "span", String(item.seatCount), { className: "lr-mono-cnt" }),
    );
    btn.append(compactFace);

    // Peek expanded horizontal browser-tab face (edge-faded title + inline relation subtitle + metrics)
    const peekFace = doc.createElement("span");
    peekFace.className = "lr-peek-face";

    const mainCol = doc.createElement("span");
    mainCol.className = "lr-peek-main";
    const titleEl = te(doc, "span", labelText, { className: "lr-peek-title" });
    mainCol.append(titleEl);

    // Compact relation / status subline right inside the expanded tab (eliminates jumpy external popovers!)
    /** @type {string[]} */
    const subParts = [];
    if (isCur) {
      if (item.workingCount > 0) subParts.push(`${item.workingCount} busy`);
      if (item.failedCount > 0) subParts.push(`${item.failedCount} failed`);
      else if (item.blockedCount > 0) subParts.push(`${item.blockedCount} blocked`);
      if (subParts.length === 0) subParts.push("Active board");
    } else {
      if (rel.devices.length > 0) {
        subParts.push(
          rel.devices.length === 1
            ? visible(rel.devices[0] ?? "")
            : `${visible(rel.devices[0] ?? "")} +${rel.devices.length - 1}`,
        );
      }
      if (rel.quotas.length > 0) {
        const qFirst = rel.hotQuotas[0] ?? rel.quotas[0] ?? "";
        subParts.push(visible(qFirst));
      }
      if (subParts.length === 0) {
        subParts.push(item.workingCount > 0 ? `${item.workingCount} busy` : "Independent");
      }
    }
    const subEl = te(doc, "span", subParts.join(" · "), { className: "lr-peek-sub" });
    mainCol.append(subEl);

    const metaCol = doc.createElement("span");
    metaCol.className = "lr-peek-meta";
    // Micro relation indicators when sharing device / hot quota
    if (!isCur && (rel.devices.length > 0 || rel.quotas.length > 0)) {
      const dots = doc.createElement("span");
      dots.className = "lr-peek-dots";
      if (rel.devices.length > 0) {
        const d = doc.createElement("i");
        d.className = "is-dev";
        dots.append(d);
      }
      if (rel.quotas.length > 0) {
        const q = doc.createElement("i");
        q.className = rel.hotQuotas.length > 0 ? "is-hot" : "is-quota";
        dots.append(q);
      }
      metaCol.append(dots);
    }
    metaCol.append(te(doc, "span", String(item.seatCount), { className: "lr-peek-cnt" }));

    peekFace.append(mainCol, metaCol);
    btn.append(peekFace);

    // Single borderless status pip in top-right corner when failed or blocked
    if (item.failedCount > 0 || item.blockedCount > 0) {
      const pip = doc.createElement("span");
      pip.className = `lr-spine-pip ${item.failedCount > 0 ? "is-fail" : "is-warn"}`;
      pip.setAttribute("aria-hidden", "true");
      btn.append(pip);
    }

    btn.addEventListener("pointerenter", () => onEnterTab(item, rel, isCur));
    btn.addEventListener("pointerleave", clearHover);
    btn.addEventListener("focus", () => onEnterTab(item, rel, isCur));
    btn.addEventListener("blur", clearHover);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (item.line === currentLine) return;
      const oldIdx = orderedAll.findIndex((x) => x.line === currentLine);
      const curPos = orderedAll.findIndex((x) => x.line === item.line);
      const dir = oldIdx >= 0 && curPos !== oldIdx ? (curPos > oldIdx ? 1 : -1) : 0;
      clearHover();
      setPeeking(false);
      ctx.onSelectLine(item.line, /** @type {-1 | 0 | 1} */ (dir));
    });

    btnByLine.set(item.line, btn);
    return btn;
  };

  let tabCounter = 0;

  if (useTwoZone && pinnedLines.length > 0) {
    const pinZone = doc.createElement("div");
    pinZone.className = "lr-pinned-zone";
    for (const item of pinnedLines) {
      pinZone.append(createTabButton(item, tabCounter++, false));
    }
    const sep = doc.createElement("div");
    sep.className = "lr-zone-sep";
    sep.setAttribute("aria-hidden", "true");
    body.append(pinZone, sep);
  }

  const scrollZone = doc.createElement("div");
  scrollZone.className = `lr-scroll-zone${useTwoZone ? " is-scrollable" : " is-stretch"}`;
  for (const item of scrollLines) {
    scrollZone.append(createTabButton(item, tabCounter++, !useTwoZone));
  }
  body.append(scrollZone);

  railEl.append(body);

  // Restore scroll position & update edge-feather classes
  const syncScrollFade = () => {
    const over = scrollZone.scrollHeight > scrollZone.clientHeight + 2;
    const atTop = scrollZone.scrollTop <= 2;
    const atBottom = scrollZone.scrollTop + scrollZone.clientHeight >= scrollZone.scrollHeight - 2;
    scrollZone.classList.toggle("is-overflowing", over);
    scrollZone.classList.toggle("has-fade-top", over && !atTop);
    scrollZone.classList.toggle("has-fade-bottom", over && !atBottom);
  };

  if (runtime.scrollTop > 0) {
    scrollZone.scrollTop = runtime.scrollTop;
  }

  // Layout converged 90° orthogonal blueprint bus lanes (auto-synced to scroll & hover peek width!)
  const layoutBus = (/** @type {boolean} */ animateDraw = false) => {
    syncScrollFade();
    const bodyRect = body.getBoundingClientRect();
    const curBtn = btnByLine.get(currentLine);
    if (curBtn === undefined || bodyRect.height <= 0) return;

    const curRect = curBtn.getBoundingClientRect();
    const curY = curRect.top - bodyRect.top + curRect.height / 2;
    const curRightX = curRect.right - bodyRect.left + 1;

    busSvg.replaceChildren();
    runtime.busPaths.clear();

    const trackW = Math.max(Math.ceil(curRightX + 26), Math.round(bodyRect.width));
    const trackH = Math.max(60, Math.round(bodyRect.height));
    busSvg.setAttribute("viewBox", `0 0 ${trackW} ${trackH}`);

    const scrollRect = scrollZone.getBoundingClientRect();
    const isScrollOverflow = scrollZone.scrollHeight > scrollZone.clientHeight + 2;

    /** @type {{ line: string, y: number, rightX: number, dist: number, priority: number, offTop: boolean, offBottom: boolean, rel: LineRelationSummary }[]} */
    const candidates = [];
    for (const item of orderedAll) {
      if (item.line === currentLine) continue;
      const rel = relByLine.get(item.line);
      if (rel === undefined || (rel.devices.length === 0 && rel.quotas.length === 0)) continue;
      const b = btnByLine.get(item.line);
      if (b === undefined) continue;
      const br = b.getBoundingClientRect();
      const inScroll = scrollZone.contains(b);
      const offTop = inScroll && isScrollOverflow && br.bottom < scrollRect.top + 8;
      const offBottom = inScroll && isScrollOverflow && br.top > scrollRect.bottom - 8;
      const rawY = br.top - bodyRect.top + br.height / 2;
      const clampedY = offTop
        ? scrollRect.top - bodyRect.top + 4
        : offBottom
          ? scrollRect.bottom - bodyRect.top - 4
          : rawY;
      const rightX = br.right - bodyRect.left + 1;
      const priority =
        (item.line === runtime.lastHovered ? 100 : 0) +
        (rel.hotQuotas.length > 0 ? 40 : 0) +
        (item.failedCount > 0 ? 25 : item.blockedCount > 0 ? 15 : 0) +
        rel.devices.length * 6 +
        rel.quotas.length * 3;
      candidates.push({
        line: item.line,
        y: clampedY,
        rightX,
        dist: Math.abs(clampedY - curY),
        priority,
        offTop,
        offBottom,
        rel,
      });
    }

    // Converge bus lanes cleanly when many lines exist (keep top priority + always include hovered line)
    const maxLanes = useTwoZone || isScrollOverflow ? MAX_OVERFLOW_BUS_LANES : MAX_REST_BUS_LANES;
    const selected = [...candidates]
      .sort((a, b) => b.priority - a.priority || a.dist - b.dist)
      .slice(0, maxLanes)
      .sort((a, b) => a.dist - b.dist);

    const reduced = prefersReducedMotion();

    if (selected.length > 0) {
      busSvg.append(
        svgEl(doc, "rect", {
          x: curRightX - 1.5,
          y: curY - 2,
          width: 4,
          height: 4,
          rx: 0.6,
          class: "lr-bus-origin",
        }),
      );
    }

    const baseLaneX = curRightX + 6;
    selected.forEach((t, i) => {
      const laneX = baseLaneX + (i % 4) * 4.2;
      const endX = t.offTop || t.offBottom ? laneX : t.rightX;
      const d = buildOrthogonalBusD(curRightX, endX, curY, t.y, laneX);
      const kindCls =
        t.rel.hotQuotas.length > 0 ? "is-hot" : t.rel.devices.length > 0 ? "is-device" : "is-quota";
      const isHi = runtime.lastHovered !== null && runtime.lastHovered === t.line;
      const isDim =
        runtime.lastHovered !== null &&
        runtime.lastHovered !== currentLine &&
        runtime.lastHovered !== t.line;
      const pathEl = svgEl(doc, "path", {
        d,
        class: `lr-bus-path ${kindCls}${isHi ? " is-hi" : ""}${isDim ? " is-dim" : ""}`,
        "data-bus-line": t.line,
      });
      busSvg.append(pathEl);
      runtime.busPaths.set(t.line, pathEl);

      if (t.offTop || t.offBottom) {
        // Off-viewport continuation micro-chevron at scroll edge
        const dir = t.offTop ? -1 : 1;
        busSvg.append(
          svgEl(doc, "path", {
            d: `M ${(laneX - 2.6).toFixed(1)} ${(t.y - dir * 2.5).toFixed(1)} L ${laneX.toFixed(1)} ${t.y.toFixed(1)} L ${(laneX + 2.6).toFixed(1)} ${(t.y - dir * 2.5).toFixed(1)}`,
            fill: "none",
            class: `lr-bus-path ${kindCls}`,
            "data-bus-term": t.line,
          }),
        );
      } else {
        busSvg.append(
          svgEl(doc, "rect", {
            x: t.rightX - 1,
            y: t.y - 1.5,
            width: 3,
            height: 3,
            rx: 0.5,
            class: `lr-bus-term ${kindCls}${isHi ? " is-hi" : ""}${isDim ? " is-dim" : ""}`,
            "data-bus-term": t.line,
          }),
        );
      }

      if (animateDraw && !reduced) {
        try {
          const geom = /** @type {SVGPathElement} */ (/** @type {unknown} */ (pathEl));
          const len = typeof geom.getTotalLength === "function" ? geom.getTotalLength() : 0;
          if (len > 0 && typeof pathEl.animate === "function") {
            pathEl.style.strokeDasharray = `${len.toFixed(1)}`;
            pathEl.style.strokeDashoffset = `${len.toFixed(1)}`;
            const delay = ctx.animateBus ? 200 + i * 42 : i * 32;
            const anim = pathEl.animate(
              [{ strokeDashoffset: `${len.toFixed(1)}` }, { strokeDashoffset: "0" }],
              { duration: 340, delay, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
            );
            anim.onfinish = () => {
              pathEl.style.strokeDasharray = "";
              pathEl.style.strokeDashoffset = "";
            };
          }
        } catch {
          // Synthetic DOM fallback
        }
      }
    });
  };

  runtime.recalcBus = () => layoutBus(false);

  scrollZone.addEventListener(
    "scroll",
    () => {
      runtime.scrollTop = scrollZone.scrollTop;
      layoutBus(false);
    },
    { passive: true },
  );

  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => layoutBus(shouldAnimateBus));
  } else {
    layoutBus(shouldAnimateBus);
  }
}

/**
 * Snapshots live screen positions and hues of every visible `All lines` pebble BEFORE hiding `#constellation-view`.
 * @param {HTMLElement | null} constViewEl
 * @param {readonly { line: string, hueKey: keyof typeof MORANDI_HUES }[]} lineHues
 * @returns {Map<string, CapturedLineShape>}
 */
export function captureConstellationOrbs(constViewEl, lineHues) {
  /** @type {Map<string, CapturedLineShape>} */
  const out = new Map();
  if (constViewEl === null || constViewEl.hidden) return out;
  const hueByLine = new Map(lineHues.map((x) => [x.line, x.hueKey]));
  const islands = constViewEl.querySelectorAll(".c-island[data-const-line]");
  for (const el of islands) {
    const line = el.getAttribute("data-const-line");
    if (!line) continue;
    const surf =
      constViewEl.querySelector(`.c-pebble-surface[data-pebble-surface="${CSS.escape(line)}"]`) ??
      el;
    const r = surf.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const fallbackHue = MORANDI_HUE_KEYS[out.size % MORANDI_HUE_KEYS.length] ?? "sky";
    const visD = Math.max(54, Math.min(r.width, r.height) * 0.74);
    out.set(line, {
      line,
      x: r.left + (r.width - visD) / 2,
      y: r.top + (r.height - visD) / 2,
      w: visD,
      h: visD,
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
      r: visD / 2,
      shape: "circle",
      hueKey: hueByLine.get(line) ?? fallbackHue,
    });
  }
  return out;
}

/**
 * Snapshots live screen positions and dimensions of every visible vertical tab strip in `#line-rail`.
 * @param {HTMLElement | null} railEl
 * @returns {Map<string, CapturedLineShape>}
 */
export function captureRailOrbs(railEl) {
  /** @type {Map<string, CapturedLineShape>} */
  const out = new Map();
  if (railEl === null || railEl.hidden) return out;
  const railRect = railEl.getBoundingClientRect();
  const items = railEl.querySelectorAll(".lr-item[data-rail-line]");
  for (const el of items) {
    const line = el.getAttribute("data-rail-line");
    if (!line) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.bottom < railRect.top || r.top > railRect.bottom) continue;
    const hk = /** @type {keyof typeof MORANDI_HUES} */ (el.getAttribute("data-rail-hue") ?? "sky");
    out.set(line, {
      line,
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
      r: Math.min(r.width, r.height) / 2,
      shape: "strip",
      hueKey: Object.hasOwn(MORANDI_HUES, hk) ? hk : "sky",
    });
  }
  return out;
}

/**
 * Builds a borderless noisy shape-morphing flight element.
 * @param {Document} doc
 * @param {keyof typeof MORANDI_HUES} hueKey
 * @param {number} width
 * @param {number} height
 * @param {string} extraClass
 */
function buildFlightShapeEl(doc, hueKey, width, height, extraClass = "") {
  const hue = hueOf(hueKey);
  const el = doc.createElement("div");
  el.className = `sf-orb ${extraClass}`.trim();
  el.style.width = `${Math.round(width)}px`;
  el.style.height = `${Math.round(height)}px`;
  el.style.background = `radial-gradient(circle at 28% 24%, ${hue.mist} 0%, ${hue.fillA} 32%, ${hue.fillMid} 68%, ${hue.fillB} 100%)`;
  return el;
}

/**
 * Runs shape-morphing FLIP flight between `All lines` pebbles and Full-Height Vertical Spine Strips.
 * @param {{
 *   doc: Document,
 *   flightLayerEl: HTMLElement | null,
 *   scanBeamEl: HTMLElement | null,
 *   railEl: HTMLElement | null,
 *   constViewEl: HTMLElement | null,
 *   viewportEl: HTMLElement | null,
 *   toConstellation: boolean,
 *   activeLine: string | null,
 *   fromOrbs: Map<string, CapturedLineShape>,
 *   toOrbs: Map<string, CapturedLineShape>,
 * }} opts
 * @returns {() => void}
 */
export function playSpatialOrbFlight(opts) {
  const {
    doc,
    flightLayerEl,
    scanBeamEl,
    railEl,
    constViewEl,
    toConstellation,
    activeLine,
    fromOrbs,
    toOrbs,
  } = opts;

  if (
    flightLayerEl === null ||
    prefersReducedMotion() ||
    typeof flightLayerEl.animate !== "function" ||
    fromOrbs.size === 0 ||
    toOrbs.size === 0
  ) {
    return () => {};
  }

  /** @type {Animation[]} */
  const anims = [];
  let cleaned = false;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    for (const a of anims) {
      try {
        a.cancel();
      } catch {
        // Ignore already-canceled animations.
      }
    }
    flightLayerEl.replaceChildren();
    flightLayerEl.hidden = true;
    railEl?.classList.remove("is-flight-landing", "is-rail-sweeping");
    constViewEl?.classList.remove("is-flight-landing");
  };

  flightLayerEl.replaceChildren();
  flightLayerEl.hidden = false;

  const stageRect = flightLayerEl.getBoundingClientRect();
  const ox0 = stageRect.left;
  const oy0 = stageRect.top;

  if (!toConstellation) {
    railEl?.classList.add("is-flight-landing", "is-rail-sweeping");

    const chosenFrom = activeLine !== null ? fromOrbs.get(activeLine) : undefined;
    if (chosenFrom !== undefined) {
      const wash = buildFlightShapeEl(
        doc,
        chosenFrom.hueKey,
        chosenFrom.w,
        chosenFrom.h,
        "is-wash",
      );
      wash.style.left = `${Math.round(chosenFrom.x - ox0)}px`;
      wash.style.top = `${Math.round(chosenFrom.y - oy0)}px`;
      wash.style.borderRadius = "999px";
      flightLayerEl.append(wash);
      anims.push(
        wash.animate(
          [
            { transform: "scale(1)", opacity: 0.48 },
            { transform: "scale(4.4)", opacity: 0.22, offset: 0.42 },
            { transform: "scale(10.5)", opacity: 0 },
          ],
          { duration: 560, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "forwards" },
        ),
      );
      const ring = doc.createElement("div");
      ring.className = "sf-ring";
      ring.style.width = `${Math.round(chosenFrom.w)}px`;
      ring.style.height = `${Math.round(chosenFrom.h)}px`;
      ring.style.left = `${Math.round(chosenFrom.x - ox0)}px`;
      ring.style.top = `${Math.round(chosenFrom.y - oy0)}px`;
      ring.style.borderColor = hueOf(chosenFrom.hueKey).orbit;
      flightLayerEl.append(ring);
      anims.push(
        ring.animate(
          [
            { transform: "scale(1)", opacity: 0.72 },
            { transform: "scale(2.8)", opacity: 0.3, offset: 0.5 },
            { transform: "scale(5.2)", opacity: 0 },
          ],
          { duration: 520, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "forwards" },
        ),
      );
    }

    if (scanBeamEl !== null && typeof scanBeamEl.animate === "function") {
      anims.push(
        scanBeamEl.animate(
          [
            { opacity: 0, transform: "translateX(0px)" },
            { opacity: 0.9, transform: "translateX(26px)", offset: 0.32 },
            { opacity: 0.55, transform: "translateX(68px)", offset: 0.78 },
            { opacity: 0, transform: "translateX(94px)" },
          ],
          { duration: 480, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        ),
      );
    }

    const pairs = [...toOrbs.values()]
      .map((to) => ({ from: fromOrbs.get(to.line), to }))
      .filter((p) => p.from !== undefined)
      .sort((a, b) => a.to.y - b.to.y);

    let maxEnd = 460;
    pairs.forEach((p, i) => {
      const from = /** @type {CapturedLineShape} */ (p.from);
      const to = p.to;
      const el = buildFlightShapeEl(doc, to.hueKey, to.w, to.h);
      el.style.left = `${Math.round(to.x - ox0)}px`;
      el.style.top = `${Math.round(to.y - oy0)}px`;
      flightLayerEl.append(el);

      const dx = from.cx - to.cx;
      const dy = from.cy - to.cy;
      const sx = Math.max(0.4, from.w / Math.max(1, to.w));
      const sy = Math.max(0.4, from.h / Math.max(1, to.h));
      const bowY = (dy >= 0 ? -1 : 1) * Math.min(44, Math.hypot(dx, dy) * 0.08);
      const delay = Math.min(180, i * 22);
      const dur = 420;
      maxEnd = Math.max(maxEnd, delay + dur + 30);

      anims.push(
        el.animate(
          [
            {
              transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`,
              borderRadius: "50%",
              opacity: 0.9,
            },
            {
              transform: `translate(${(dx * 0.38).toFixed(1)}px, ${(dy * 0.38 + bowY).toFixed(1)}px) scale(${(1 + (sx - 1) * 0.34).toFixed(3)}, ${(1 + (sy - 1) * 0.34).toFixed(3)})`,
              borderRadius: "24%",
              opacity: 0.95,
              offset: 0.48,
            },
            {
              transform: "translate(0px, 0px) scale(1, 1)",
              borderRadius: "0 5px 5px 0",
              opacity: 1,
            },
          ],
          { duration: dur, delay, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
        ),
      );
    });

    const revealTimer = setTimeout(
      () => {
        railEl?.classList.remove("is-flight-landing");
      },
      Math.max(260, maxEnd - 110),
    );
    const endTimer = setTimeout(cleanup, maxEnd + 40);
    return () => {
      clearTimeout(revealTimer);
      clearTimeout(endTimer);
      cleanup();
    };
  }

  constViewEl?.classList.add("is-flight-landing");
  if (scanBeamEl !== null && typeof scanBeamEl.animate === "function") {
    anims.push(
      scanBeamEl.animate(
        [
          { opacity: 0, transform: "translateX(72px)" },
          { opacity: 0.85, transform: "translateX(40px)", offset: 0.3 },
          { opacity: 0.5, transform: "translateX(6px)", offset: 0.78 },
          { opacity: 0, transform: "translateX(-8px)" },
        ],
        { duration: 380, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      ),
    );
  }

  const pairs = [...toOrbs.values()]
    .map((to) => ({ from: fromOrbs.get(to.line), to }))
    .filter((p) => p.from !== undefined);

  let maxEnd = 420;
  pairs.forEach((p, i) => {
    const from = /** @type {CapturedLineShape} */ (p.from);
    const to = p.to;
    const el = buildFlightShapeEl(doc, to.hueKey, to.w, to.h);
    el.style.left = `${Math.round(to.x - ox0)}px`;
    el.style.top = `${Math.round(to.y - oy0)}px`;
    flightLayerEl.append(el);

    const dx = from.cx - to.cx;
    const dy = from.cy - to.cy;
    const sx = Math.max(0.15, from.w / Math.max(1, to.w));
    const sy = Math.max(0.15, from.h / Math.max(1, to.h));
    const bowY = (dy >= 0 ? -1 : 1) * Math.min(42, Math.hypot(dx, dy) * 0.08);
    const delay = Math.min(160, i * 16);
    const dur = 400;
    maxEnd = Math.max(maxEnd, delay + dur + 30);

    anims.push(
      el.animate(
        [
          {
            transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`,
            borderRadius: "0 6px 6px 0",
            opacity: 0.94,
          },
          {
            transform: `translate(${(dx * 0.46).toFixed(1)}px, ${(dy * 0.46 + bowY).toFixed(1)}px) scale(${(sx + (1 - sx) * 0.56).toFixed(3)}, ${(sy + (1 - sy) * 0.56).toFixed(3)})`,
            borderRadius: "36%",
            opacity: 0.95,
            offset: 0.48,
          },
          {
            transform: "translate(0px, 0px) scale(1, 1)",
            borderRadius: "50%",
            opacity: 0.96,
          },
        ],
        { duration: dur, delay, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
      ),
    );
  });

  const revealTimer = setTimeout(
    () => {
      constViewEl?.classList.remove("is-flight-landing");
    },
    Math.max(220, maxEnd - 105),
  );
  const endTimer = setTimeout(cleanup, maxEnd + 40);
  return () => {
    clearTimeout(revealTimer);
    clearTimeout(endTimer);
    cleanup();
  };
}

/**
 * Captures screen-space geometry of all device enclosures, collapsed pools, and seat cards
 * immediately BEFORE a pool expand or fold toggles so we can run a 60fps card-deal FLIP animation.
 * @param {HTMLElement | null} graphHost
 * @param {number} camScale
 * @returns {PoolFlipSnapshot}
 */
export function capturePoolFlipSnapshot(graphHost, camScale = 1) {
  /** @type {PoolFlipSnapshot} */
  const snap = {
    enclosures: new Map(),
    pools: new Map(),
    seats: new Map(),
    scale: Number.isFinite(camScale) && camScale > 0 ? camScale : 1,
  };
  if (graphHost === null) return snap;

  for (const g of graphHost.querySelectorAll(".t-encl-group[data-encl]")) {
    const name = g.getAttribute("data-encl");
    const box = g.querySelector(".t-encl") ?? g;
    if (!name) continue;
    const r = box.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      snap.enclosures.set(name, { x: r.left, y: r.top, w: r.width, h: r.height });
    }
  }
  for (const p of graphHost.querySelectorAll(".t-pool[data-pool-key]")) {
    const key = p.getAttribute("data-pool-key");
    if (!key) continue;
    const r = p.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      snap.pools.set(key, { x: r.left, y: r.top, w: r.width, h: r.height });
    }
  }
  for (const s of graphHost.querySelectorAll(".t-node[data-seat]")) {
    const name = s.getAttribute("data-seat");
    if (!name) continue;
    const r = s.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      snap.seats.set(name, { x: r.left, y: r.top, w: r.width, h: r.height, label: name });
    }
  }
  return snap;
}

/**
 * Plays tactile 60fps Card-Deal (on expand) and Card-Gather (on fold) FLIP animations across
 * unfolded seats, device enclosures, sibling enclosures, and the deck itself.
 * @param {{
 *   doc: Document,
 *   graphHost: HTMLElement | null,
 *   flightLayerEl: HTMLElement | null,
 *   before: PoolFlipSnapshot,
 *   poolKey: string | null,
 *   isExpanding: boolean,
 *   camScale?: number,
 * }} opts
 */
export function playPoolFlipAnimation(opts) {
  const { doc, graphHost, flightLayerEl, before, poolKey, isExpanding } = opts;
  if (graphHost === null || prefersReducedMotion()) return;
  const sc =
    opts.camScale !== undefined && Number.isFinite(opts.camScale) && opts.camScale > 0
      ? opts.camScale
      : before.scale;

  for (const g of graphHost.querySelectorAll(".t-encl-group[data-encl]")) {
    const name = g.getAttribute("data-encl");
    if (!name) continue;
    const oldBox = before.enclosures.get(name);
    const rectEl = /** @type {SVGElement | null} */ (g.querySelector(".t-encl"));
    if (oldBox === undefined || rectEl === null) continue;
    const nr = rectEl.getBoundingClientRect();
    if (nr.width <= 0 || nr.height <= 0) continue;

    const dx = (oldBox.x - nr.left) / sc;
    const dy = (oldBox.y - nr.top) / sc;
    const sx = oldBox.w / nr.width;
    const sy = oldBox.h / nr.height;
    const moved = Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5;
    const resized = Math.abs(sx - 1) > 0.03 || Math.abs(sy - 1) > 0.03;

    if (moved && typeof g.animate === "function") {
      g.animate(
        [
          { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)` },
          { transform: "translate(0px, 0px)" },
        ],
        { duration: 320, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
    if (resized && typeof rectEl.animate === "function") {
      const rx0 = Number(rectEl.getAttribute("x")) || 0;
      const ry0 = Number(rectEl.getAttribute("y")) || 0;
      rectEl.style.transformOrigin = `${rx0}px ${ry0}px`;
      const anim = rectEl.animate(
        [{ transform: `scale(${sx.toFixed(3)}, ${sy.toFixed(3)})` }, { transform: "scale(1, 1)" }],
        { duration: 320, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      anim.onfinish = () => {
        rectEl.style.transformOrigin = "";
      };
    }
  }

  for (const p of graphHost.querySelectorAll(".t-pool[data-pool-key]")) {
    const key = p.getAttribute("data-pool-key");
    if (!key) continue;
    const oldP = before.pools.get(key);
    const nr = p.getBoundingClientRect();
    if (oldP !== undefined && typeof p.animate === "function") {
      const dx = (oldP.x - nr.left) / sc;
      const dy = (oldP.y - nr.top) / sc;
      if (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5) {
        p.animate(
          [
            { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)` },
            { transform: "translate(0px, 0px)" },
          ],
          { duration: 310, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        );
      }
    }
  }

  if (isExpanding) {
    const deckOrigin = poolKey !== null ? before.pools.get(poolKey) : undefined;
    let dealIdx = 0;
    for (const s of graphHost.querySelectorAll(".t-node[data-seat]")) {
      const name = s.getAttribute("data-seat");
      if (!name || typeof s.animate !== "function") continue;
      const nr = s.getBoundingClientRect();
      const oldS = before.seats.get(name);
      if (oldS !== undefined) {
        const dx = (oldS.x - nr.left) / sc;
        const dy = (oldS.y - nr.top) / sc;
        if (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5) {
          s.animate(
            [
              { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)` },
              { transform: "translate(0px, 0px)" },
            ],
            { duration: 310, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          );
        }
        continue;
      }

      const dx = deckOrigin !== undefined ? (deckOrigin.x - nr.left) / sc : 0;
      const dy = deckOrigin !== undefined ? (deckOrigin.y - nr.top) / sc : -18;
      const delay = Math.min(180, dealIdx * 26);
      dealIdx += 1;
      s.animate(
        [
          {
            transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(0.9)`,
            opacity: 0.12,
          },
          {
            transform: `translate(${(dx * 0.18).toFixed(1)}px, ${(dy * 0.18).toFixed(1)}px) scale(1.015)`,
            opacity: 0.96,
            offset: 0.72,
          },
          { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
        ],
        {
          duration: 330,
          delay,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "backwards",
        },
      );
    }

    if (poolKey !== null) {
      const foldBtn = graphHost.querySelector(
        `.t-encl-fold-btn[data-fold-pool="${CSS.escape(poolKey)}"]`,
      );
      if (foldBtn !== null && typeof foldBtn.animate === "function") {
        foldBtn.animate(
          [
            { opacity: 0, transform: "translateY(-4px)" },
            { opacity: 1, transform: "translateY(0px)" },
          ],
          {
            duration: 220,
            delay: 130,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "backwards",
          },
        );
      }
    }
    return;
  }

  const nowSeats = new Set(
    [...graphHost.querySelectorAll(".t-node[data-seat]")].map(
      (n) => n.getAttribute("data-seat") ?? "",
    ),
  );
  for (const s of graphHost.querySelectorAll(".t-node[data-seat]")) {
    const name = s.getAttribute("data-seat");
    if (!name || typeof s.animate !== "function") continue;
    const oldS = before.seats.get(name);
    if (oldS === undefined) continue;
    const nr = s.getBoundingClientRect();
    const dx = (oldS.x - nr.left) / sc;
    const dy = (oldS.y - nr.top) / sc;
    if (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5) {
      s.animate(
        [
          { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)` },
          { transform: "translate(0px, 0px)" },
        ],
        { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
  }

  const targetPoolEl =
    poolKey !== null
      ? graphHost.querySelector(`.t-pool[data-pool-key="${CSS.escape(poolKey)}"]`)
      : graphHost.querySelector(".t-pool");
  if (targetPoolEl === null) return;
  const targetRect = targetPoolEl.getBoundingClientRect();

  if (typeof targetPoolEl.animate === "function") {
    const boxEl = /** @type {SVGElement | null} */ (targetPoolEl.querySelector(".t-pool-box"));
    if (boxEl !== null) {
      const bx = Number(boxEl.getAttribute("x")) + Number(boxEl.getAttribute("width")) / 2;
      const by = Number(boxEl.getAttribute("y")) + Number(boxEl.getAttribute("height")) / 2;
      boxEl.style.transformOrigin = `${bx}px ${by}px`;
      const settle = boxEl.animate(
        [
          { transform: "scale(0.94)", opacity: 0.72 },
          { transform: "scale(1.045)", opacity: 1, offset: 0.58 },
          { transform: "scale(1)", opacity: 1 },
        ],
        {
          duration: 280,
          delay: 90,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "backwards",
        },
      );
      settle.onfinish = () => {
        boxEl.style.transformOrigin = "";
      };
    }
  }

  if (flightLayerEl === null || typeof flightLayerEl.animate !== "function") return;
  const vanished = [...before.seats.entries()].filter(([name]) => !nowSeats.has(name)).reverse();
  if (vanished.length === 0) return;

  const layerRect = flightLayerEl.getBoundingClientRect();
  flightLayerEl.hidden = false;
  /** @type {HTMLElement[]} */
  const ghosts = [];
  let maxEnd = 280;

  vanished.forEach(([, seatBox], idx) => {
    const card = doc.createElement("div");
    card.className = "sf-pool-card-ghost";
    card.style.left = `${Math.round(seatBox.x - layerRect.left)}px`;
    card.style.top = `${Math.round(seatBox.y - layerRect.top)}px`;
    card.style.width = `${Math.round(seatBox.w)}px`;
    card.style.height = `${Math.round(seatBox.h)}px`;
    card.textContent = visible(seatBox.label);
    flightLayerEl.append(card);
    ghosts.push(card);

    const dx = targetRect.left - seatBox.x;
    const dy = targetRect.top - seatBox.y;
    const delay = Math.min(130, idx * 18);
    const dur = 240;
    maxEnd = Math.max(maxEnd, delay + dur + 30);
    card.animate(
      [
        { transform: "translate(0px, 0px) scale(1)", opacity: 0.92 },
        {
          transform: `translate(${(dx * 0.85).toFixed(1)}px, ${(dy * 0.85).toFixed(1)}px) scale(0.95)`,
          opacity: 0.72,
          offset: 0.72,
        },
        { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(0.92)`, opacity: 0 },
      ],
      { duration: dur, delay, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );
  });

  setTimeout(() => {
    for (const g of ghosts) g.remove();
    if (flightLayerEl.childElementCount === 0) flightLayerEl.hidden = true;
  }, maxEnd + 20);
}
