// Bounded Soft-Body Power-Voronoi Pebble Islands renderer & 60fps spring-damped physics engine.
// Pure DOM & SVG node construction — zero string-to-HTML, zero blur filters, 100% CSP compliant.

import { octagonPoints, svgEl, te } from "./canvas-shared.js";
import {
  analyzeCoastlineExposure,
  arcPathD,
  buildRegularPolygon,
  clip,
  clipPolygonHalfPlane,
  computePowerVoronoiPebble,
  constellationLayout,
  cosmosTetherPath,
  fitPebbleLabel,
  MORANDI_HUE_KEYS,
  MORANDI_HUES,
  mergeCloseVertices,
  PEBBLE_LIGHT_VARIANTS,
  polygonChordAtY,
  polygonToFilletedPath,
  SOFT_COSMOS_CONFIG,
  stateClass,
  stepSoftCosmosPhysics,
} from "./graph.js";
import { appendSvgIcon, deviceIconName, hostIconName } from "./icons.js";
import { prefersReducedMotion } from "./motion.js";
import { visible } from "./text.js";

export {
  analyzeCoastlineExposure,
  arcPathD,
  buildRegularPolygon,
  clipPolygonHalfPlane,
  computePowerVoronoiPebble,
  mergeCloseVertices,
  polygonToFilletedPath,
  SOFT_COSMOS_CONFIG,
  stepSoftCosmosPhysics,
};

const MAX_SHOWN_SEATS = 10;

/** @param {string | undefined} c */
function hueOf(c) {
  return MORANDI_HUES[/** @type {keyof typeof MORANDI_HUES} */ (c ?? "sky")] ?? MORANDI_HUES.sky;
}

/**
 * Urgency sort rank for seat status indicators so abnormal/active seats are never dropped when
 * a line exceeds `MAX_SHOWN_SEATS`.
 * @param {Record<string, unknown>} s
 */
function seatUrgencyRank(s) {
  const st = stateClass(s["state"]);
  if (st === "failed" || st === "start_failed") return 0;
  if (st === "blocked") return 1;
  if (st === "working" || st === "starting") return 2;
  return 3;
}

/**
 * Appends a distinct geometric shape per seat state so states are never encoded by color alone:
 * - `failed` / `start_failed`: cross (`×`) in red
 * - `blocked`: exclamation mark (`!`) in amber
 * - `working` / `starting`: filled circle in blue
 * - `idle` / other: hollow ring in green / slate
 * @param {Document} doc
 * @param {SVGElement} parent
 * @param {number} ox
 * @param {number} oy
 * @param {string} st
 */
function appendSeatStatusShape(doc, parent, ox, oy, st) {
  const xStr = ox.toFixed(1);
  const yStr = oy.toFixed(1);
  if (st === "failed" || st === "start_failed") {
    const g = svgEl(doc, "g", {
      "data-seat-state": st,
      "data-seat-shape": "cross",
    });
    const d = `M ${(ox - 3.1).toFixed(1)} ${(oy - 3.1).toFixed(1)} L ${(ox + 3.1).toFixed(1)} ${(oy + 3.1).toFixed(1)} M ${(ox + 3.1).toFixed(1)} ${(oy - 3.1).toFixed(1)} L ${(ox - 3.1).toFixed(1)} ${(oy + 3.1).toFixed(1)}`;
    g.append(
      svgEl(doc, "path", {
        d,
        fill: "none",
        stroke: "#fbfaf7",
        "stroke-width": 3.4,
        "stroke-linecap": "round",
      }),
      svgEl(doc, "path", {
        d,
        fill: "none",
        stroke: "#dc2626",
        "stroke-width": 1.9,
        "stroke-linecap": "round",
      }),
    );
    parent.append(g);
    return;
  }
  if (st === "blocked") {
    const g = svgEl(doc, "g", {
      "data-seat-state": "blocked",
      "data-seat-shape": "exclamation",
    });
    const barD = `M ${xStr} ${(oy - 4.1).toFixed(1)} L ${xStr} ${(oy + 0.6).toFixed(1)}`;
    g.append(
      svgEl(doc, "path", {
        d: barD,
        fill: "none",
        stroke: "#fbfaf7",
        "stroke-width": 3.5,
        "stroke-linecap": "round",
      }),
      svgEl(doc, "circle", { cx: xStr, cy: (oy + 3.3).toFixed(1), r: 2.1, fill: "#fbfaf7" }),
      svgEl(doc, "path", {
        d: barD,
        fill: "none",
        stroke: "#b45309",
        "stroke-width": 2,
        "stroke-linecap": "round",
      }),
      svgEl(doc, "circle", { cx: xStr, cy: (oy + 3.3).toFixed(1), r: 1.25, fill: "#b45309" }),
    );
    parent.append(g);
    return;
  }
  if (st === "working" || st === "starting") {
    parent.append(
      svgEl(doc, "circle", {
        cx: xStr,
        cy: yStr,
        r: 3.4,
        fill: "#0284c7",
        stroke: "#fbfaf7",
        "stroke-width": 0.9,
        "data-seat-state": st,
        "data-seat-shape": "filled",
      }),
    );
    return;
  }
  parent.append(
    svgEl(doc, "circle", {
      cx: xStr,
      cy: yStr,
      r: 3.1,
      fill: "none",
      stroke: st === "idle" ? "#059669" : "#64748b",
      "stroke-width": 1.6,
      "data-seat-state": st,
      "data-seat-shape": "hollow",
    }),
  );
}

/**
 * Computes strictly disjoint vertical interior bands for a pebble of radius `R` so seat dots,
 * line name, meta summary, attention badge, and quick action buttons never collide.
 * @param {number} R
 * @param {boolean} hasBadge
 */
function computePebbleBands(R, hasBadge) {
  if (R <= 62) {
    if (hasBadge) {
      return {
        isSmall: true,
        coreY: -27,
        coreR: 10,
        nameY: 1,
        metaY: 13,
        badgeY: 17,
        badgeH: 14,
        btnY: 35,
        btnH: 15,
        labelFontPx: 10.5,
      };
    }
    return {
      isSmall: true,
      coreY: -21,
      coreR: 12,
      nameY: 8,
      metaY: 20,
      badgeY: 0,
      badgeH: 0,
      btnY: 27,
      btnH: 16,
      labelFontPx: 10.5,
    };
  }
  if (R <= 84) {
    return {
      isSmall: false,
      coreY: -Math.round(R * 0.43),
      coreR: Math.max(15, Math.round(R * 0.23)),
      nameY: 7,
      metaY: 21,
      badgeY: 26,
      badgeH: 15,
      btnY: hasBadge ? 46 : 31,
      btnH: 16,
      labelFontPx: 12,
    };
  }
  return {
    isSmall: false,
    coreY: -Math.round(R * 0.44),
    coreR: Math.min(23, Math.round(R * 0.22)),
    nameY: 4,
    metaY: 18,
    badgeY: 24,
    badgeH: 15,
    btnY: hasBadge ? 45 : 30,
    btnH: 16,
    labelFontPx: 12,
  };
}

/**
 * Fits an SVG `<text>` element inside `maxWidthPx`, falling back from `fitPebbleLabel` to live
 * `getComputedTextLength()` verification so rendered glyphs never protrude outside a pebble.
 * @param {SVGElement} textEl
 * @param {string} raw
 * @param {number} r
 * @param {number} fontPx
 * @param {number} maxWidthPx
 */
function applyFittedSvgText(textEl, raw, r, fontPx, maxWidthPx) {
  let fitted = visible(fitPebbleLabel(raw, r, fontPx, maxWidthPx));
  textEl.textContent = fitted;
  const measure = /** @type {{ getComputedTextLength?: () => number }} */ (
    /** @type {unknown} */ (textEl)
  ).getComputedTextLength;
  if (typeof measure === "function") {
    try {
      let curLen = measure.call(textEl);
      if (curLen > maxWidthPx && raw.length > 2) {
        let cut = Math.min(raw.length - 1, Math.max(2, fitted.length - 1));
        while (cut >= 2 && curLen > maxWidthPx) {
          fitted = `${visible(raw.slice(0, cut).trimEnd())}…`;
          textEl.textContent = fitted;
          curLen = measure.call(textEl);
          cut -= 1;
        }
      }
    } catch {
      // Unattached or synthetic SVG nodes may throw on getComputedTextLength.
    }
  }
}

/**
 * Builds a pure-SVG seamless 180×180 frosted-glass film grain `<filter>` + `<pattern>`
 * (`feTurbulence stitchTiles="stitch"` + `feColorMatrix` + centered `feComponentTransfer`,
 * strictly zero blur, zero `data:` URLs). Rasterized once into a cached pattern tile so
 * dragging remains locked at 60/120fps.
 * @param {Document} doc
 */
function buildGrainPatternDefs(doc) {
  const tileSize = 180;
  const flt = svgEl(doc, "filter", {
    id: "c-grain-tile-flt",
    x: "0%",
    y: "0%",
    width: "100%",
    height: "100%",
    "color-interpolation-filters": "sRGB",
  });
  flt.append(
    svgEl(doc, "feTurbulence", {
      type: "fractalNoise",
      baseFrequency: "0.92",
      numOctaves: "3",
      seed: "7",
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
  // Centered monochrome grain around mid-gray so overlay blend adds crisp frosted tooth
  const transfer = svgEl(doc, "feComponentTransfer", { in: "mono", result: "grain" });
  for (const tag of ["feFuncR", "feFuncG", "feFuncB"]) {
    transfer.append(svgEl(doc, tag, { type: "linear", slope: "2.15", intercept: "-0.575" }));
  }
  transfer.append(svgEl(doc, "feFuncA", { type: "linear", slope: "0", intercept: "1" }));
  flt.append(transfer);

  const pat = svgEl(doc, "pattern", {
    id: "c-grain-tile",
    patternUnits: "userSpaceOnUse",
    width: tileSize,
    height: tileSize,
  });
  pat.append(
    svgEl(doc, "rect", {
      x: 0,
      y: 0,
      width: tileSize,
      height: tileSize,
      fill: "#808080",
      filter: "url(#c-grain-tile-flt)",
    }),
  );
  return { flt, pat };
}

/**
 * Computes intersection area between two axis-aligned rectangles.
 * @param {{ x: number, y: number, w: number, h: number }} a
 * @param {{ x: number, y: number, w: number, h: number }} b
 */
function rectOverlapArea(a, b) {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ox * oy;
}

/**
 * Evaluates a point on the cosmos cubic tether `M sx sy C sx midY tx midY tx ty`.
 * @param {number} sx
 * @param {number} sy
 * @param {number} tx
 * @param {number} ty
 * @param {"device" | "quota"} kind
 * @param {number} t
 */
function sampleTetherPoint(sx, sy, tx, ty, kind, t) {
  const midY = Math.round((sy + ty) / 2 + (kind === "quota" ? 12 : -4));
  const inv = 1 - t;
  const b0 = inv * inv * inv;
  const b1 = 3 * inv * inv * t;
  const b2 = 3 * inv * t * t;
  const b3 = t * t * t;
  return {
    x: b0 * sx + b1 * sx + b2 * tx + b3 * tx,
    y: b0 * sy + b1 * midY + b2 * midY + b3 * ty,
  };
}

/**
 * Ignores spurious `lostpointercapture` events fired by Blink while the primary mouse button is
 * still held; window-level listeners remain attached to finish or cancel the drag cleanly.
 * @param {PointerEvent} ev
 * @param {number} activePid
 */
function isSpuriousLostCapture(ev, activePid) {
  if (activePid === -1) return true;
  if (typeof ev.pointerId === "number" && ev.pointerId !== activePid) return true;
  return ev.pointerType === "mouse" && typeof ev.buttons === "number" && (ev.buttons & 1) !== 0;
}

/**
 * @typedef {{
 *   id: string,
 *   isGhost: boolean,
 *   x: number, y: number, vx: number, vy: number, r: number,
 *   pinned: boolean,
 *   pinOrder: number,
 *   hueKey: string,
 *   loadRatio: number | null,
 *   hasFail: boolean,
 *   failedCount: number,
 *   blockedOnlyCount: number,
 *   workingCount: number,
 *   fullLabel: string,
 *   fullMeta: string,
 *   labelFontPx: number,
 *   nameY: number,
 *   metaY: number,
 *   nameTxt: SVGElement | null,
 *   metaTxt: SVGElement | null,
 *   ig: SVGElement,
 *   surfaceGroup: SVGElement,
 *   clipPathEl: SVGElement,
 *   paintGroup: SVGElement,
 *   fillPath: SVGElement,
 *   hitPath: SVGElement,
 *   outerGroup: SVGElement,
 *   outerTrack: SVGElement,
 *   outerHi: SVGElement,
 *   outerSat: SVGElement,
 *   outerSatHalo: SVGElement,
 *   innerRelay: SVGElement,
 *   innerHi: SVGElement,
 *   innerSat: SVGElement,
 *   contentGroup: SVGElement,
 *   coreY: number,
 *   coreR: number,
 * }} PebbleNodeRuntime
 *
 * @typedef {{
 *   el: SVGElement,
 *   line: string,
 *   resourceId: string,
 *   kind: "device" | "quota",
 *   level: "ok" | "near" | "at",
 *   sx: number,
 *   sy: number,
 *   tx: number,
 *   ty: number,
 * }} TetherRuntime
 *
 * @typedef {{
 *   svg: SVGElement,
 *   islandsLayer: SVGElement,
 *   width: number,
 *   height: number,
 *   centerX: number,
 *   centerY: number,
 *   bounds: { left: number, right: number, top: number, bottom: number },
 *   nodes: PebbleNodeRuntime[],
 *   tetherEls: TetherRuntime[],
 *   resEls: { el: SVGElement, id: string, x: number, y: number, baseX: number, baseY: number, w: number, h: number }[],
 *   rafId: number,
 *   lastTs: number,
 *   nonDragElapsedSec: number,
 *   draggedIdx: number,
 *   nextPinOrder: number,
 *   draggedResId: string | null,
 *   hoveredIdx: number,
 *   pinnedFocus: string | null,
 *   hoverFocus: string | null,
 *   resizeObs: ResizeObserver | null,
 *   cleanups: (() => void)[],
 *   destroyed: boolean,
 * }} CosmosRuntime
 */

/** @type {WeakMap<HTMLElement, CosmosRuntime>} */
const COSMOS_RUNTIMES = new WeakMap();

/** @param {CosmosRuntime} rt */
function destroyCosmosRuntime(rt) {
  rt.destroyed = true;
  rt.resizeObs?.disconnect();
  if (rt.rafId !== 0 && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(rt.rafId);
    rt.rafId = 0;
  }
  for (const fn of rt.cleanups) fn();
  rt.cleanups.length = 0;
}

/**
 * Bounded Soft-Body Power-Voronoi Pebble Islands (`#cosmos-stage`).
 *
 * @param {{
 *   doc: Document,
 *   stageEl: HTMLElement,
 *   viewportEl: HTMLElement,
 *   tooltipEl: HTMLElement,
 *   currentLine: string | null,
 *   islands: {
 *     line: string, displayName?: string, color?: string,
 *     mode: "star" | "mesh", team: boolean, hubName: string | null,
 *     seats: Record<string, unknown>[], blockedCount: number, workingCount: number, waitCount: number,
 *     doneTasks: number, totalTasks: number,
 *   }[],
 *   resources: { devices: import("./threads.js").SharedResourceNode[], quotas: import("./threads.js").SharedResourceNode[] },
 *   offsets: Map<string, { dx: number, dy: number }>,
 *   savedPositions?: Map<string, { x: number, y: number }>,
 *   focusKey: string | null,
 *   animateEnter?: boolean,
 *   onPositionsChange?: (posMap: Map<string, { x: number, y: number }>) => void,
 *   onFocusChange: (key: string | null) => void,
 *   onSelectLine: (line: string, origin?: { cx: number, cy: number }) => void,
 *   onQuickDispatchLine: (line: string, triggerEl?: Element | null) => void,
 *   onCreateProject?: () => void,
 *   onEditProject?: (line: string) => void,
 * }} ctx
 */
export function renderConstellationCosmos(ctx) {
  const { doc, stageEl, viewportEl, tooltipEl } = ctx;
  tooltipEl.hidden = true;

  const prevRuntime = COSMOS_RUNTIMES.get(stageEl);

  if (ctx.islands.length === 0) {
    if (prevRuntime !== undefined) {
      destroyCosmosRuntime(prevRuntime);
      COSMOS_RUNTIMES.delete(stageEl);
    }
    stageEl.replaceChildren(
      te(doc, "p", "Loading lines and shared resources…", { className: "hint" }),
    );
    return;
  }

  // Never tear down the DOM mid-drag (protects pointer capture & 60fps glide)
  if (
    prevRuntime !== undefined &&
    (prevRuntime.draggedIdx >= 0 || prevRuntime.draggedResId !== null) &&
    prevRuntime.svg.isConnected !== false
  ) {
    return;
  }

  const reducedMotion = prefersReducedMotion();
  const rawVpW = Math.round(viewportEl.clientWidth || 0);
  const rawVpH = Math.round(viewportEl.clientHeight || 0);
  const vpW = Math.max(960, rawVpW || 1200);
  const vpH = Math.max(480, rawVpH || 620);
  const mergedPositions = new Map(ctx.savedPositions ?? []);
  if (prevRuntime !== undefined) {
    for (const nd of prevRuntime.nodes) {
      mergedPositions.set(nd.id, { x: nd.x, y: nd.y });
    }
    for (const re of prevRuntime.resEls) {
      if (re.x !== re.baseX || re.y !== re.baseY) {
        mergedPositions.set(`res:${re.id}`, { x: re.x, y: re.y });
      }
    }
  }

  const lay = constellationLayout({
    width: vpW,
    height: vpH,
    islands: ctx.islands,
    devices: ctx.resources.devices,
    quotas: ctx.resources.quotas,
    offsets: ctx.offsets,
    savedPositions: mergedPositions,
    showAddGhost: typeof ctx.onCreateProject === "function",
  });

  if (prevRuntime !== undefined) {
    destroyCosmosRuntime(prevRuntime);
  }

  const svg = svgEl(doc, "svg", {
    viewBox: `0 0 ${lay.width} ${lay.height}`,
    role: "img",
    "aria-label": "batolin all-lines overview",
  });

  // 1. Cached 180×180 seamless frosted film-grain pattern & per-pebble luminous washes
  const defs = svgEl(doc, "defs", {});
  const grainDefs = buildGrainPatternDefs(doc);
  defs.append(grainDefs.flt, grainDefs.pat);
  svg.append(defs);

  /** @type {TetherRuntime[]} */
  const tetherEls = [];
  /** @type {CosmosRuntime["resEls"]} */
  const resEls = [];
  /** @type {PebbleNodeRuntime[]} */
  const pebbleNodes = [];

  const orbitsLayer = svgEl(doc, "g", { class: "c-layer-orbits" });
  const surfacesLayer = svgEl(doc, "g", { class: "c-layer-surfaces" });

  /** @type {CosmosRuntime} */
  const runtime = {
    svg,
    islandsLayer: svgEl(doc, "g", { class: "c-layer-islands" }),
    width: lay.width,
    height: lay.height,
    centerX: lay.centerX,
    centerY: lay.centerY,
    bounds: lay.bounds,
    nodes: pebbleNodes,
    tetherEls,
    resEls,
    rafId: 0,
    lastTs: 0,
    nonDragElapsedSec: 0,
    draggedIdx: -1,
    nextPinOrder: prevRuntime?.nextPinOrder ?? 0,
    draggedResId: null,
    hoveredIdx: -1,
    pinnedFocus: prevRuntime?.pinnedFocus ?? null,
    hoverFocus: ctx.focusKey,
    resizeObs: null,
    cleanups: [],
    destroyed: false,
  };

  /**
   * Positions the hover detail card in the nearest unobstructed viewport slot so it never covers
   * neighboring resource cards or highlighted/visible dashed tethers.
   * @param {{ x: number, y: number, w: number, h: number }} targetSvgRect
   * @param {string} title
   * @param {string} sub
   */
  const showTipForTarget = (targetSvgRect, title, sub) => {
    const vr = viewportEl.getBoundingClientRect();
    const sr = svg.getBoundingClientRect();
    const vw = vr.width || lay.width;
    const vh = vr.height || lay.height;
    const scaleX = sr.width > 0 ? sr.width / lay.width : vw / lay.width;
    const scaleY = sr.height > 0 ? sr.height / lay.height : vh / lay.height;
    const offX = sr.width > 0 ? sr.left - vr.left : 0;
    const offY = sr.height > 0 ? sr.top - vr.top : 0;
    const toVpX = (/** @type {number} */ sx) => offX + sx * scaleX;
    const toVpY = (/** @type {number} */ sy) => offY + sy * scaleY;

    tooltipEl.replaceChildren(
      te(doc, "div", title, { className: "tt-head" }),
      te(doc, "div", sub, { className: "tt-sub" }),
    );
    tooltipEl.hidden = false;
    const tw = tooltipEl.offsetWidth || 240;
    const th = tooltipEl.offsetHeight || 52;
    const pad = 12;
    const maxX = Math.max(pad, vw - tw - pad);
    const maxY = Math.max(pad, vh - th - pad);
    const clampX = (/** @type {number} */ x) => Math.min(Math.max(pad, x), maxX);
    const clampY = (/** @type {number} */ y) => Math.min(Math.max(pad, y), maxY);

    const targetVp = {
      cx: toVpX(targetSvgRect.x + targetSvgRect.w / 2),
      cy: toVpY(targetSvgRect.y + targetSvgRect.h / 2),
      left: toVpX(targetSvgRect.x),
      right: toVpX(targetSvgRect.x + targetSvgRect.w),
      top: toVpY(targetSvgRect.y),
      bottom: toVpY(targetSvgRect.y + targetSvgRect.h),
    };

    const resRects = runtime.resEls.map((re) => ({
      x: toVpX(re.x) - 6,
      y: toVpY(re.y) - 6,
      w: re.w * scaleX + 12,
      h: re.h * scaleY + 12,
    }));
    const islRects = runtime.nodes.map((nd) => ({
      x: toVpX(nd.x - nd.r) - 4,
      y: toVpY(nd.y - nd.r) - 4,
      w: nd.r * 2 * scaleX + 8,
      h: nd.r * 2 * scaleY + 8,
    }));

    /** @type {{ x: number, y: number }[]} */
    const activeTetherPts = [];
    for (const teItem of runtime.tetherEls) {
      const visibleAtRest =
        teItem.kind === "quota" && (teItem.level === "near" || teItem.level === "at");
      if (!teItem.el.classList.contains("is-hi") && !visibleAtRest) continue;
      for (let k = 0; k <= 12; k++) {
        const pt = sampleTetherPoint(
          teItem.sx,
          teItem.sy,
          teItem.tx,
          teItem.ty,
          teItem.kind,
          k / 12,
        );
        activeTetherPts.push({ x: toVpX(pt.x), y: toVpY(pt.y) });
      }
    }

    let spineMinX = vw;
    let spineMaxX = 0;
    let spineTop = vh;
    for (const rr of resRects) {
      if (rr.x < spineMinX) spineMinX = rr.x;
      if (rr.x + rr.w > spineMaxX) spineMaxX = rr.x + rr.w;
      if (rr.y < spineTop) spineTop = rr.y;
    }

    /** @type {{ x: number, y: number }[]} */
    const candidates = [
      { x: pad, y: pad },
      { x: maxX, y: pad },
      { x: pad, y: maxY },
      { x: maxX, y: maxY },
      { x: clampX(targetVp.right + 14), y: clampY(targetVp.top) },
      { x: clampX(targetVp.left - tw - 14), y: clampY(targetVp.top) },
    ];
    if (resRects.length > 0) {
      candidates.push(
        { x: clampX(spineMinX - tw - 14), y: clampY(spineTop) },
        { x: clampX(spineMaxX + 14), y: clampY(spineTop) },
      );
    }

    let bestX = pad;
    let bestY = pad;
    let bestScore = Number.POSITIVE_INFINITY;

    for (const cand of candidates) {
      const box = { x: cand.x, y: cand.y, w: tw, h: th };
      let score = 0;
      for (const rr of resRects) {
        const ov = rectOverlapArea(box, rr);
        if (ov > 0) score += 100_000 + ov * 10;
      }
      for (const pt of activeTetherPts) {
        if (
          pt.x >= box.x - 6 &&
          pt.x <= box.x + box.w + 6 &&
          pt.y >= box.y - 6 &&
          pt.y <= box.y + box.h + 6
        ) {
          score += 50_000;
        }
      }
      for (const ir of islRects) {
        const ov = rectOverlapArea(box, ir);
        if (ov > 0) score += 20_000 + ov * 4;
      }
      const dist = Math.hypot(box.x + tw / 2 - targetVp.cx, box.y + th / 2 - targetVp.cy);
      score += dist * 0.25;
      if (score < bestScore) {
        bestScore = score;
        bestX = box.x;
        bestY = box.y;
      }
    }

    if (tooltipEl.style !== undefined) {
      tooltipEl.style.left = `${Math.round(bestX)}px`;
      tooltipEl.style.top = `${Math.round(bestY)}px`;
    }
  };

  const hideTip = () => {
    tooltipEl.hidden = true;
  };

  const isCosmosVisible = () => {
    if (runtime.destroyed || runtime.svg.isConnected === false) return false;
    if (doc.hidden === true) return false;
    if (viewportEl.hidden === true) return false;
    if (typeof viewportEl.closest === "function" && viewportEl.closest("[hidden]") !== null) {
      return false;
    }
    return true;
  };

  const activeFocusKey = () =>
    runtime.draggedResId !== null
      ? runtime.draggedResId
      : runtime.draggedIdx >= 0
        ? (() => {
            const dn = runtime.nodes[runtime.draggedIdx];
            return dn && !dn.isGhost ? `line:${dn.id}` : null;
          })()
        : (runtime.hoverFocus ?? runtime.pinnedFocus);

  const activeBreatheIdx = () => {
    if (reducedMotion || runtime.draggedIdx >= 0) return -1;
    if (runtime.hoveredIdx >= 0) return runtime.hoveredIdx;
    const fk = runtime.pinnedFocus;
    if (fk?.startsWith("line:")) {
      const targetLine = fk.slice(5);
      return runtime.nodes.findIndex((n) => !n.isGhost && n.id === targetLine);
    }
    return -1;
  };

  /** Updates noise-reduced tethers & resource card highlights in place (zero DOM rebuild). */
  const applySpotlight = () => {
    const fk = activeFocusKey();
    /** @type {Set<string> | null} */
    let hiLines = null;
    /** @type {Set<string> | null} */
    let hiResources = null;
    if (fk !== null) {
      hiLines = new Set();
      hiResources = new Set();
      if (fk.startsWith("line:")) {
        const ln = fk.slice(5);
        hiLines.add(ln);
        for (const t of tetherEls) if (t.line === ln) hiResources.add(t.resourceId);
      } else {
        hiResources.add(fk);
        for (const t of tetherEls) if (t.resourceId === fk) hiLines.add(t.line);
      }
    }
    for (const item of tetherEls) {
      const isHi =
        fk !== null &&
        ((fk.startsWith("line:") && item.line === fk.slice(5)) || item.resourceId === fk);
      item.el.classList.toggle("is-hi", isHi);
      item.el.classList.toggle("is-dim", fk !== null && !isHi);
    }
    for (const item of resEls) {
      const isHi = hiResources?.has(item.id) ?? false;
      item.el.classList.toggle("is-hi", isHi);
      item.el.classList.toggle("is-dim", hiResources !== null && !isHi);
    }
    for (const nd of pebbleNodes) {
      if (nd.isGhost) continue;
      const isHi = hiLines?.has(nd.id) ?? false;
      const isDim =
        hiLines !== null && !isHi && runtime.draggedIdx < 0 && runtime.draggedResId === null;
      nd.ig.classList.toggle("is-hi", isHi);
      nd.ig.classList.toggle("is-dim", isDim);
      nd.surfaceGroup.classList.toggle("is-hi", isHi);
      nd.surfaceGroup.classList.toggle("is-dim", isDim);
      nd.outerGroup.classList.toggle("is-dim", isDim);
    }
  };

  const persistPositions = () => {
    if (typeof ctx.onPositionsChange !== "function") return;
    /** @type {Map<string, { x: number, y: number }>} */
    const posMap = new Map();
    for (const nd of runtime.nodes) {
      posMap.set(nd.id, { x: nd.x, y: nd.y });
    }
    for (const re of runtime.resEls) {
      posMap.set(`res:${re.id}`, { x: re.x, y: re.y });
    }
    ctx.onPositionsChange(posMap);
  };

  /** Recomputes all Power-Voronoi pebble paths, adaptive outer/inner star-orbits, and live tethers. */
  const syncGeometryFrame = () => {
    /** @type {Map<string, PebbleNodeRuntime>} */
    const byLine = new Map();
    for (let i = 0; i < runtime.nodes.length; i++) {
      const nd = /** @type {PebbleNodeRuntime} */ (runtime.nodes[i]);
      if (!nd.isGhost) byLine.set(nd.id, nd);

      const poly = computePowerVoronoiPebble(i, runtime.nodes, runtime.bounds);
      const pathD = polygonToFilletedPath(poly, SOFT_COSMOS_CONFIG.FILLET_MAX);
      const txStr = `translate(${nd.x.toFixed(1)} ${nd.y.toFixed(1)})`;

      // Center interior content inside the actual clipped polygon bbox so squeezed pebbles stay balanced
      let contentCx = nd.x;
      let contentCy = nd.y;
      if (poly.length >= 3) {
        let minX = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        for (const p of poly) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
        if (Number.isFinite(minX) && Number.isFinite(maxX)) {
          contentCx = (minX + maxX) / 2;
          contentCy = (minY + maxY) / 2;
        }
      }
      const contentTx = `translate(${contentCx.toFixed(1)} ${contentCy.toFixed(1)})`;

      if (nd.isGhost) {
        nd.fillPath.setAttribute("d", pathD);
      } else {
        nd.clipPathEl.setAttribute("d", pathD);
        nd.paintGroup.setAttribute("transform", txStr);
        nd.hitPath.setAttribute("d", pathD);
      }
      nd.contentGroup.setAttribute("transform", contentTx);

      if (!nd.isGhost) {
        // Fit line label and meta strictly inside the live polygon chord at each baseline
        if (nd.nameTxt !== null) {
          const chord = polygonChordAtY(poly, contentCy + nd.nameY);
          const safeHalf =
            chord !== null
              ? Math.min(contentCx - chord.left, chord.right - contentCx) - 10
              : nd.r * 0.72;
          const maxW = Math.max(38, safeHalf * 2);
          applyFittedSvgText(nd.nameTxt, nd.fullLabel, nd.r, nd.labelFontPx, maxW);
        }
        if (nd.metaTxt !== null) {
          const chord = polygonChordAtY(poly, contentCy + nd.metaY);
          const safeHalf =
            chord !== null
              ? Math.min(contentCx - chord.left, chord.right - contentCx) - 8
              : nd.r * 0.74;
          const maxW = Math.max(38, safeHalf * 2);
          applyFittedSvgText(nd.metaTxt, nd.fullMeta, nd.r, 8.8, maxW);
        }

        // Only draw progress arcs when there are measurable tasks (`loadRatio !== null`)
        if (nd.loadRatio === null) {
          nd.outerGroup.setAttribute("visibility", "hidden");
          nd.outerTrack.setAttribute("d", "");
          nd.outerHi.setAttribute("d", "");
          nd.innerRelay.classList.remove("is-active");
          nd.innerHi.setAttribute("d", "");
        } else {
          nd.outerGroup.removeAttribute("visibility");
          const exp = analyzeCoastlineExposure(i, runtime.nodes, runtime.bounds);
          const isEnclosed = exp.mode === "enclosed";

          nd.outerGroup.classList.toggle("is-enclosed", isEnclosed);
          if (!isEnclosed) {
            const trackD = arcPathD(nd.x, nd.y, exp.orbitR, exp.startRad, exp.endRad);
            nd.outerTrack.setAttribute("d", trackD);
            const span = exp.endRad - exp.startRad;
            const hiSpan = Math.max(0.14, span * Math.min(0.84, Math.max(0.08, nd.loadRatio)));
            const hiStart = exp.startRad + (span - hiSpan) * 0.28;
            const hiEnd = hiStart + hiSpan;
            nd.outerHi.setAttribute("d", arcPathD(nd.x, nd.y, exp.orbitR, hiStart, hiEnd));
            const satX = nd.x + Math.cos(hiEnd) * exp.orbitR;
            const satY = nd.y + Math.sin(hiEnd) * exp.orbitR;
            nd.outerSat.setAttribute("cx", satX.toFixed(1));
            nd.outerSat.setAttribute("cy", satY.toFixed(1));
            nd.outerSatHalo.setAttribute("cx", satX.toFixed(1));
            nd.outerSatHalo.setAttribute("cy", satY.toFixed(1));
          }

          nd.innerRelay.classList.toggle("is-active", isEnclosed);
          if (isEnclosed) {
            const inSpan = Math.PI * (0.28 + Math.min(1, nd.loadRatio) * 0.95);
            const inStart = -Math.PI * 0.85;
            const inEnd = inStart + inSpan;
            nd.innerHi.setAttribute("d", arcPathD(0, nd.coreY, nd.coreR, inStart, inEnd));
            nd.innerSat.setAttribute("cx", (Math.cos(inEnd) * nd.coreR).toFixed(1));
            nd.innerSat.setAttribute("cy", (nd.coreY + Math.sin(inEnd) * nd.coreR).toFixed(1));
          }
        }
      }
    }

    /** @type {Map<string, CosmosRuntime["resEls"][number]>} */
    const resMap = new Map(runtime.resEls.map((r) => [r.id, r]));
    for (const t of tetherEls) {
      const nd = byLine.get(t.line);
      const re = resMap.get(t.resourceId);
      if (nd === undefined || re === undefined) continue;
      const tx = re.x + re.w / 2;
      const cardBelow = re.y + re.h / 2 >= nd.y;
      const ty = cardBelow ? re.y : re.y + re.h;
      const sx = nd.x + Math.max(-20, Math.min(20, (tx - nd.x) * 0.1));
      const sy = cardBelow ? nd.y + nd.r : nd.y - nd.r;
      t.sx = sx;
      t.sy = sy;
      t.tx = tx;
      t.ty = ty;
      t.el.setAttribute("d", cosmosTetherPath(sx, sy, tx, ty, t.kind));
    }
  };

  let pendingPersist = false;
  const stopPhysicsLoop = () => {
    if (runtime.rafId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(runtime.rafId);
      runtime.rafId = 0;
    }
    for (const nd of runtime.nodes) {
      nd.vx = 0;
      nd.vy = 0;
    }
  };

  if (typeof doc.addEventListener === "function") {
    const onVisChange = () => {
      if (doc.hidden === true) stopPhysicsLoop();
    };
    doc.addEventListener("visibilitychange", onVisChange);
    runtime.cleanups.push(() => {
      if (typeof doc.removeEventListener === "function") {
        doc.removeEventListener("visibilitychange", onVisChange);
      }
    });
  }

  const wakePhysics = () => {
    if (
      reducedMotion ||
      !isCosmosVisible() ||
      runtime.rafId !== 0 ||
      typeof requestAnimationFrame !== "function"
    ) {
      return;
    }
    runtime.lastTs = 0;
    runtime.nonDragElapsedSec = 0;
    let syncDepth = 0;
    const tick = (/** @type {number} */ ts) => {
      if (!isCosmosVisible()) {
        stopPhysicsLoop();
        return;
      }
      const validTs = typeof ts === "number" && Number.isFinite(ts);
      const dt = !validTs || runtime.lastTs === 0 ? 1 / 60 : (ts - runtime.lastTs) / 1000;
      if (validTs) runtime.lastTs = ts;
      if (runtime.draggedIdx >= 0) {
        runtime.nonDragElapsedSec = 0;
      } else {
        runtime.nonDragElapsedSec += Math.min(0.05, Math.max(0.001, dt));
      }
      const { settled } = stepSoftCosmosPhysics(
        runtime.nodes,
        dt,
        { x: runtime.centerX, y: runtime.centerY },
        runtime.bounds,
        {
          draggedIdx: runtime.draggedIdx,
          breatheIdx: activeBreatheIdx(),
          elapsedSec: runtime.nonDragElapsedSec,
        },
      );
      syncGeometryFrame();
      if (settled) {
        runtime.rafId = 0;
        if (pendingPersist) {
          pendingPersist = false;
          persistPositions();
        }
        return;
      }
      syncDepth += 1;
      if (!validTs && syncDepth >= 16) {
        stopPhysicsLoop();
        return;
      }
      runtime.rafId = requestAnimationFrame(tick);
    };
    runtime.rafId = requestAnimationFrame(tick);
  };

  // 2. Resource Tether Arcs (normal hidden at rest; near/at quota tethers remain visible at rest)
  const tetherLayer = svgEl(doc, "g", { class: "c-layer-tethers" });
  for (const t of lay.tethers) {
    const cls = [
      "c-tether",
      t.kind === "quota" ? "is-quota" : "",
      t.level === "at" ? "is-crit" : t.level === "near" ? "is-hot" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const pathEl = svgEl(doc, "path", { d: t.d, class: cls });
    tetherLayer.append(pathEl);
    tetherEls.push({
      el: pathEl,
      line: t.line,
      resourceId: t.resourceId,
      kind: t.kind,
      level: t.level,
      sx: 0,
      sy: 0,
      tx: 0,
      ty: 0,
    });
  }
  svg.append(tetherLayer);

  /** @param {PointerEvent} ev */
  const toSvgCoords = (ev) => {
    const r = svg.getBoundingClientRect();
    const sx = r.width > 0 ? lay.width / r.width : 1;
    const sy = r.height > 0 ? lay.height / r.height : 1;
    return { x: (ev.clientX - r.left) * sx, y: (ev.clientY - r.top) * sy };
  };

  const win = doc.defaultView ?? null;

  // 3. Lower Shared Physical Machines & Quota Pools Spine (freely draggable cards with live tethers)
  const resLayer = svgEl(doc, "g", { class: "c-layer-resources" });
  if (lay.devices.length > 0) {
    const d0 = /** @type {import("./graph.js").CosmosResource} */ (lay.devices[0]);
    const dLast = /** @type {import("./graph.js").CosmosResource} */ (
      lay.devices[lay.devices.length - 1]
    );
    const midX = (d0.x + dLast.x + dLast.w) / 2;
    const dl = svgEl(doc, "text", {
      x: midX,
      y: d0.y + d0.h + 18,
      "text-anchor": "middle",
      class: "c-spine-lbl",
    });
    dl.textContent = "Shared devices";
    svg.append(dl);
  }
  if (lay.quotas.length > 0) {
    const q0 = /** @type {import("./graph.js").CosmosResource} */ (lay.quotas[0]);
    const qLast = /** @type {import("./graph.js").CosmosResource} */ (
      lay.quotas[lay.quotas.length - 1]
    );
    const midX = (q0.x + qLast.x + qLast.w) / 2;
    const ql = svgEl(doc, "text", {
      x: midX,
      y: q0.y + q0.h + 18,
      "text-anchor": "middle",
      class: "c-spine-lbl",
    });
    ql.textContent = "Shared account quotas";
    svg.append(ql);
  }

  for (const res of [...lay.devices, ...lay.quotas]) {
    const rg = svgEl(doc, "g", {
      class: ["c-res", res.level === "at" ? "is-at" : res.level === "near" ? "is-near" : ""]
        .filter(Boolean)
        .join(" "),
      "data-cosmos-res": res.id,
    });
    rg.append(
      svgEl(doc, "rect", {
        x: res.x,
        y: res.y,
        width: res.w,
        height: res.h,
        rx: 10,
        class: "c-res-box",
      }),
    );
    appendSvgIcon(
      doc,
      rg,
      res.kind === "device" ? deviceIconName(res.label) : hostIconName(res.host ?? null),
      res.x + 10,
      res.y + 11,
      13,
      "t-encl-ic",
    );
    const nm = svgEl(doc, "text", { x: res.x + 27, y: res.y + 21, class: "c-res-name" });
    nm.textContent = visible(clip(res.label, 19));
    rg.append(nm);

    const lineUnit = res.lines.length === 1 ? "line" : "lines";
    const sub = svgEl(doc, "text", { x: res.x + 27, y: res.y + 35, class: "c-res-sub" });
    const quotaSub = res.observedLabel ? `${res.sub} · ${res.observedLabel}` : res.sub;
    sub.textContent =
      res.kind === "device"
        ? `${res.lines.length} ${lineUnit} · ${res.sub}`
        : `${quotaSub} · ${res.lines.length} ${lineUnit}`;
    rg.append(sub);

    if (res.kind === "quota" && typeof res.usedPct === "number") {
      const bx = res.x + 10;
      const by = res.y + res.h - 5;
      const bw = res.w - 20;
      rg.append(
        svgEl(doc, "rect", { x: bx, y: by, width: bw, height: 2.5, rx: 1, class: "t-ctx-track" }),
      );
      rg.append(
        svgEl(doc, "rect", {
          x: bx,
          y: by,
          width: Math.max(4, Math.round((bw * res.usedPct) / 100)),
          height: 2.5,
          rx: 1,
          class: `t-ctx-fill${res.level === "at" ? " is-crit" : res.level === "near" ? " is-high" : ""}`,
        }),
      );
    }

    const resItem = {
      el: rg,
      id: res.id,
      x: res.x,
      y: res.y,
      baseX: res.x,
      baseY: res.y,
      w: res.w,
      h: res.h,
    };
    resEls.push(resItem);
    resLayer.append(rg);

    const lineDesc = res.lines.map((l) => `${l.line} (${l.seats})`).join(" · ");
    const tipTitle =
      res.kind === "quota" &&
      res.level === "at" &&
      res.sub !== "limited" &&
      !res.sub.includes("reached")
        ? `${res.label} · ${res.sub} · quota reached`
        : `${res.label} (${res.sub})`;
    const pathNote =
      res.kind === "quota" && res.accountPath && res.accountPath !== res.label
        ? res.accountPath
        : "";
    /** @type {string[]} */
    const tipSubParts = [];
    if (pathNote !== "") tipSubParts.push(pathNote);
    if (res.kind === "quota" && res.quotaDetail) tipSubParts.push(res.quotaDetail);
    tipSubParts.push(`Lines: ${lineDesc}`, "Drag to reposition");
    const tipSub = tipSubParts.join(" · ");
    rg.addEventListener("mouseenter", () => {
      if (runtime.draggedIdx >= 0 || runtime.draggedResId !== null) return;
      runtime.hoverFocus = res.id;
      applySpotlight();
      ctx.onFocusChange(res.id);
      showTipForTarget(
        { x: resItem.x, y: resItem.y, w: resItem.w, h: resItem.h },
        tipTitle,
        tipSub,
      );
    });
    rg.addEventListener("mouseleave", () => {
      hideTip();
      if (runtime.hoverFocus === res.id) runtime.hoverFocus = null;
      applySpotlight();
      ctx.onFocusChange(runtime.pinnedFocus);
    });

    let resPid = -1;
    let resStartX = 0;
    let resStartY = 0;
    let resOffX = 0;
    let resOffY = 0;
    let resDragged = false;
    let resMoveRaf = 0;

    const flushResPos = () => {
      resMoveRaf = 0;
      rg.setAttribute(
        "transform",
        `translate(${(resItem.x - resItem.baseX).toFixed(1)} ${(resItem.y - resItem.baseY).toFixed(1)})`,
      );
      syncGeometryFrame();
    };
    const onResMove = (/** @type {PointerEvent} */ e) => {
      if (resPid !== e.pointerId || runtime.draggedResId !== res.id) return;
      if (e.pointerType === "mouse" && e.buttons === 0) {
        endResDrag(false);
        return;
      }
      if (!resDragged && Math.hypot(e.clientX - resStartX, e.clientY - resStartY) < 5) return;
      resDragged = true;
      hideTip();
      const pt = toSvgCoords(e);
      resItem.x = Math.max(12, Math.min(lay.width - resItem.w - 12, pt.x + resOffX));
      resItem.y = Math.max(16, Math.min(lay.height - resItem.h - 14, pt.y + resOffY));
      if (!reducedMotion && resMoveRaf === 0 && typeof requestAnimationFrame === "function") {
        resMoveRaf = requestAnimationFrame(flushResPos);
      } else {
        flushResPos();
      }
    };
    const detachResWin = () => {
      if (win === null || typeof win.removeEventListener !== "function") return;
      win.removeEventListener("pointermove", onResMove);
      win.removeEventListener("pointerup", onResUp);
      win.removeEventListener("pointercancel", onResCancel);
      win.removeEventListener("blur", onResCancel);
    };
    const endResDrag = (/** @type {boolean} */ allowClick) => {
      if (resPid === -1) return;
      const pid = resPid;
      resPid = -1;
      detachResWin();
      if (resMoveRaf !== 0 && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(resMoveRaf);
        flushResPos();
      }
      try {
        if (rg.hasPointerCapture?.(pid)) rg.releasePointerCapture(pid);
      } catch {
        // ignore
      }
      if (runtime.draggedResId === res.id) runtime.draggedResId = null;
      rg.classList.remove("is-dragging");
      if (allowClick && !resDragged) {
        runtime.pinnedFocus = runtime.pinnedFocus === res.id ? null : res.id;
        ctx.onFocusChange(runtime.pinnedFocus);
      } else if (resDragged) {
        persistPositions();
      }
      applySpotlight();
    };
    const onResUp = (/** @type {PointerEvent} */ e) => {
      if (resPid === e.pointerId) endResDrag(true);
    };
    const onResCancel = () => endResDrag(false);

    rg.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      // Reorder z-index BEFORE setPointerCapture so Chromium/Safari never drop capture
      if (rg.nextSibling !== null) resLayer.append(rg);
      resPid = e.pointerId;
      resStartX = e.clientX;
      resStartY = e.clientY;
      resDragged = false;
      const pt = toSvgCoords(e);
      resOffX = resItem.x - pt.x;
      resOffY = resItem.y - pt.y;
      try {
        rg.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore synthetic events
      }
      runtime.draggedResId = res.id;
      rg.classList.add("is-dragging");
      applySpotlight();
      if (win !== null && typeof win.addEventListener === "function") {
        win.addEventListener("pointermove", onResMove);
        win.addEventListener("pointerup", onResUp);
        win.addEventListener("pointercancel", onResCancel);
        win.addEventListener("blur", onResCancel);
      }
    });
    rg.addEventListener("pointermove", onResMove);
    rg.addEventListener("pointerup", onResUp);
    rg.addEventListener("pointercancel", onResCancel);
    rg.addEventListener("lostpointercapture", (e) => {
      if (!isSpuriousLostCapture(e, resPid)) onResCancel();
    });
    rg.addEventListener("click", (e) => e.stopPropagation());
  }
  svg.append(resLayer);

  // 4. Layered Bounded Soft-Body Morandi Pebbles (orbits -> grain surfaces -> interactive content)
  const islandsLayer = runtime.islandsLayer;
  svg.append(orbitsLayer, surfacesLayer, islandsLayer);

  const prevNodesById = new Map((prevRuntime?.nodes ?? []).map((n) => [n.id, n]));

  lay.islands.forEach((isl, islIdx) => {
    const prevNd = prevNodesById.get(isl.line);
    const isCur = isl.line === ctx.currentLine;

    let failedCount = 0;
    let blockedOnlyCount = 0;
    for (const s of isl.seats) {
      const st = stateClass(s["state"]);
      if (st === "failed" || st === "start_failed") failedCount += 1;
      else if (st === "blocked") blockedOnlyCount += 1;
    }
    if (failedCount === 0 && blockedOnlyCount === 0 && isl.blockedCount > 0) {
      blockedOnlyCount = isl.blockedCount;
    }
    const hasFail = failedCount > 0;
    const hasBadge = failedCount > 0 || blockedOnlyCount > 0;

    const defaultHue = MORANDI_HUE_KEYS[islIdx % MORANDI_HUE_KEYS.length] ?? "sky";
    const hueKey = isl.color && Object.hasOwn(MORANDI_HUES, isl.color) ? isl.color : defaultHue;
    const hue = hueOf(hueKey);
    const lv =
      PEBBLE_LIGHT_VARIANTS[islIdx % PEBBLE_LIGHT_VARIANTS.length] ?? PEBBLE_LIGHT_VARIANTS[0];
    const orbitColor = hasFail ? "#dc2626" : blockedOnlyCount > 0 ? "#e59e12" : hue.hi;

    // Only emit a progress arc when real tasks exist; never invent fixed fallback ratios.
    const loadRatio =
      isl.totalTasks > 0 ? Math.max(0.08, Math.min(1, isl.doneTasks / isl.totalTasks)) : null;

    // Single-clip luminous Morandi wash (zero anti-alias hairline fringe!)
    const gradId = `c-pgrad-${islIdx}`;
    const bloomId = `c-pbloom-${islIdx}`;
    const depthId = `c-pdepth-${islIdx}`;
    const mistId = `c-pmist-${islIdx}`;
    const clipId = `c-pclip-${islIdx}`;
    const pGrad = svgEl(doc, "linearGradient", {
      id: gradId,
      x1: lv.x1,
      y1: lv.y1,
      x2: lv.x2,
      y2: lv.y2,
    });
    pGrad.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": hue.fillA }),
      svgEl(doc, "stop", { offset: "52%", "stop-color": hue.fillMid }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": hue.fillB }),
    );
    const pBloom = svgEl(doc, "radialGradient", {
      id: bloomId,
      cx: lv.bx,
      cy: lv.by,
      r: "68%",
    });
    pBloom.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": hue.bloom, "stop-opacity": "0.82" }),
      svgEl(doc, "stop", { offset: "50%", "stop-color": hue.bloom, "stop-opacity": "0.32" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": hue.bloom, "stop-opacity": "0" }),
    );
    const pDepth = svgEl(doc, "radialGradient", {
      id: depthId,
      cx: lv.dx,
      cy: lv.dy,
      r: "72%",
    });
    pDepth.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": hue.depth, "stop-opacity": "0.52" }),
      svgEl(doc, "stop", { offset: "56%", "stop-color": hue.fillB, "stop-opacity": "0.18" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": hue.fillB, "stop-opacity": "0" }),
    );
    const pMist = svgEl(doc, "radialGradient", {
      id: mistId,
      cx: lv.mx,
      cy: lv.my,
      r: "60%",
    });
    pMist.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": hue.mist, "stop-opacity": "0.78" }),
      svgEl(doc, "stop", { offset: "54%", "stop-color": hue.fillA, "stop-opacity": "0.24" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": hue.fillA, "stop-opacity": "0" }),
    );
    const pClip = svgEl(doc, "clipPath", { id: clipId });
    const clipPathEl = svgEl(doc, "path", {});
    pClip.append(clipPathEl);
    defs.append(pGrad, pBloom, pDepth, pMist, pClip);

    // Put `data-const-line` strictly on the interactive `.c-island` node (1 per line).
    const ig = svgEl(doc, "g", {
      class: [
        "c-island",
        isCur ? "is-current" : "",
        hasBadge ? "has-needs" : "",
        hasFail ? "has-fail" : "",
        isl.workingCount > 0 ? "is-alive" : "",
        ctx.animateEnter && !reducedMotion ? "is-entering" : "",
      ]
        .filter(Boolean)
        .join(" "),
      "data-const-line": isl.line,
    });
    ig.style?.setProperty?.("--drag-stroke", hue.dragStroke);
    if (ctx.animateEnter && !reducedMotion) {
      ig.style?.setProperty?.("--stagger", `${islIdx * 34}ms`);
    }

    // 4a. Adaptive Open Outer Star-Orbit (rendered only when measurable tasks exist)
    const outerGroup = svgEl(doc, "g", {
      class: "c-isl-outer-orbit",
      "data-pebble-orbit": isl.line,
      "data-has-progress": loadRatio !== null ? "1" : "0",
    });
    const outerTrack = svgEl(doc, "path", {
      fill: "none",
      stroke: hue.orbit,
      "stroke-width": 1.25,
      "stroke-linecap": "round",
      class: "c-orbit-track",
    });
    const outerHi = svgEl(doc, "path", {
      fill: "none",
      stroke: orbitColor,
      "stroke-width": 2.2,
      "stroke-linecap": "round",
      class: "c-orbit-hi",
    });
    const outerSatHalo = svgEl(doc, "circle", {
      r: 6.4,
      fill: orbitColor,
      opacity: !reducedMotion && (isl.workingCount > 0 || hasBadge) ? "0.22" : "0",
      class: !reducedMotion && isl.workingCount > 0 ? "c-sat-pulse" : "c-orbit-sat-halo",
    });
    const outerSat = svgEl(doc, "circle", {
      r: 3.5,
      fill: orbitColor,
      stroke: "#fbfaf7",
      "stroke-width": 1.2,
      class: "c-orbit-sat",
    });
    outerGroup.append(outerTrack, outerHi, outerSatHalo, outerSat);
    orbitsLayer.append(outerGroup);

    // 4b. Single-clip borderless frosted-glass surface (oversized local rects -> 1 clean edge, 0px border)
    const surfaceGroup = svgEl(doc, "g", {
      class: "c-pebble-surface",
      "data-pebble-surface": isl.line,
      "clip-path": `url(#${clipId})`,
    });
    const span = Math.ceil(isl.r * 1.15);
    const rectBox = { x: -span, y: -span, width: span * 2, height: span * 2 };
    const paintGroup = svgEl(doc, "g", {});
    paintGroup.append(
      svgEl(doc, "rect", { ...rectBox, fill: `url(#${gradId})`, class: "c-pebble-fill" }),
      svgEl(doc, "rect", { ...rectBox, fill: `url(#${bloomId})`, class: "c-pebble-glow" }),
      svgEl(doc, "rect", { ...rectBox, fill: `url(#${depthId})`, class: "c-pebble-glow" }),
      svgEl(doc, "rect", { ...rectBox, fill: `url(#${mistId})`, class: "c-pebble-glow" }),
      svgEl(doc, "rect", { ...rectBox, fill: "url(#c-grain-tile)", class: "c-pebble-grain" }),
    );
    surfaceGroup.append(paintGroup);
    surfacesLayer.append(surfaceGroup);

    const hitPath = svgEl(doc, "path", { class: "c-pebble-hit" });
    ig.append(hitPath);

    // 4c. Disjoint 5-band Island Interior Group (Core -> Name -> Meta -> Badge -> Jump/Edit)
    const contentGroup = svgEl(doc, "g", { class: "c-isl-content" });
    const R = isl.r;
    const bands = computePebbleBands(R, hasBadge);
    const { coreY, coreR, isSmall, nameY, metaY, badgeY, badgeH, btnY, btnH, labelFontPx } = bands;

    contentGroup.append(
      svgEl(doc, "circle", {
        cx: 0,
        cy: coreY,
        r: coreR,
        stroke: hue.orbit,
        class: "c-isl-inner-orbit",
      }),
    );

    const innerRelay = svgEl(doc, "g", { class: "c-isl-inner-relay" });
    const innerHi = svgEl(doc, "path", {
      fill: "none",
      stroke: orbitColor,
      "stroke-width": 2.2,
      "stroke-linecap": "round",
      class: "c-inner-orbit-hi",
    });
    const innerSat = svgEl(doc, "circle", {
      r: 3.3,
      fill: orbitColor,
      stroke: hue.fillA,
      "stroke-width": 1.1,
      class: "c-inner-orbit-sat",
    });
    innerRelay.append(innerHi, innerSat);
    contentGroup.append(innerRelay);

    // Band 1: Urgency-sorted orbiting seat status shapes + "+N" overflow label
    const nonHub = isl.seats.filter((s) => String(s["seat"]) !== isl.hubName);
    const sortedNonHub = [...nonHub].sort(
      (a, b) =>
        seatUrgencyRank(a) - seatUrgencyRank(b) ||
        String(a["seat"] ?? "").localeCompare(String(b["seat"] ?? "")),
    );
    if (sortedNonHub.length > 0) {
      const shown = sortedNonHub.slice(0, MAX_SHOWN_SEATS);
      const dotsGroup = svgEl(doc, "g", { class: "c-isl-dots" });
      shown.forEach((s, i) => {
        const a = -Math.PI / 2 + (i / Math.max(1, shown.length)) * Math.PI * 2;
        const ox = Math.cos(a) * coreR;
        const oy = coreY + Math.sin(a) * coreR;
        appendSeatStatusShape(doc, dotsGroup, ox, oy, stateClass(s["state"]));
      });
      contentGroup.append(dotsGroup);

      const overflow = sortedNonHub.length - shown.length;
      if (overflow > 0) {
        const ovTxt = svgEl(doc, "text", {
          x: coreR + 8,
          y: coreY + 3,
          "text-anchor": "start",
          class: "c-seat-overflow",
          "data-seat-overflow": String(overflow),
        });
        ovTxt.textContent = `+${overflow}`;
        contentGroup.append(ovTxt);
      }
    }

    // Center hub emblem (dark-ink octagon + amber core for star; monochrome star for mesh)
    if (isl.mode === "star") {
      const hubSz = isSmall ? 13 : 16;
      const halfHub = hubSz / 2;
      contentGroup.append(
        svgEl(doc, "polygon", {
          points: octagonPoints(-halfHub, coreY - halfHub, hubSz, hubSz, isSmall ? 3.6 : 4.5),
          fill: "#1e2430",
        }),
      );
      contentGroup.append(
        svgEl(doc, "circle", { cx: 0, cy: coreY, r: isSmall ? 2.5 : 3, fill: "#f5b82e" }),
      );
    } else {
      const s = isSmall ? 5.5 : 6.8;
      const inner = s * 0.3;
      contentGroup.append(
        svgEl(doc, "polygon", {
          points: `0,${coreY - s} ${inner},${coreY - inner} ${s},${coreY} ${inner},${coreY + inner} 0,${coreY + s} ${-inner},${coreY + inner} ${-s},${coreY} ${-inner},${coreY - inner}`,
          fill: hue.hubAccent,
          opacity: isl.seats.length === 0 ? "0.55" : "0.88",
        }),
      );
    }

    // Band 2: Line Title (re-fitted dynamically to actual polygon chord width in syncGeometryFrame)
    const displayLabel = isl.displayName && isl.displayName !== "" ? isl.displayName : isl.line;
    const nameTxt = svgEl(doc, "text", {
      x: 0,
      y: nameY,
      "text-anchor": "middle",
      class: `c-isl-name${isSmall ? " is-sm" : ""}`,
    });
    nameTxt.textContent = visible(fitPebbleLabel(displayLabel, R, labelFontPx));
    contentGroup.append(nameTxt);

    // Band 3: Seat Summary Meta
    const seatUnit = isl.seats.length === 1 ? "seat" : "seats";
    const metaBits = [`${isl.seats.length} ${seatUnit}`];
    if (isl.workingCount > 0) metaBits.push(`${isl.workingCount} busy`);
    if (isl.waitCount > 0) metaBits.push(`${isl.waitCount} wait`);
    const fullMeta = metaBits.join(" · ");
    const metaTxt = svgEl(doc, "text", {
      x: 0,
      y: metaY,
      "text-anchor": "middle",
      class: "c-isl-meta",
    });
    metaTxt.textContent = fullMeta;
    contentGroup.append(metaTxt);

    // Band 4: Split Attention Badge ("1 failed · 2 blocked" / "1 failed" / "2 blocked") in its own band
    if (hasBadge) {
      const badgeParts = [];
      if (failedCount > 0) badgeParts.push(`${failedCount} failed`);
      if (blockedOnlyCount > 0) badgeParts.push(`${blockedOnlyCount} blocked`);
      const badgeText = badgeParts.join(" · ");
      const badgeW = Math.min(
        Math.round(R * 1.66),
        Math.max(46, Math.ceil(badgeText.length * 5.2 + 12)),
      );
      const bg = svgEl(doc, "g", {
        class: `c-isl-badge${hasFail ? " is-bad" : ""}`,
        "data-isl-badge": badgeText,
      });
      bg.append(
        svgEl(doc, "rect", {
          x: Math.round(-badgeW / 2),
          y: badgeY,
          width: badgeW,
          height: badgeH,
          rx: badgeH / 2,
        }),
      );
      const bt = svgEl(doc, "text", {
        x: 0,
        y: badgeY + badgeH - 4,
        "text-anchor": "middle",
      });
      bt.textContent = badgeText;
      bg.append(bt);
      contentGroup.append(bg);
    }

    // Band 5: Quick Action ("Jump" + optional Edit)
    const canEditProj = typeof ctx.onEditProject === "function";
    const qx = canEditProj ? -32 : -21;
    const qBtn = svgEl(doc, "g", { class: "c-isl-quick cc-quick-btn" });
    qBtn.append(svgEl(doc, "rect", { x: qx, y: btnY, width: 42, height: btnH, rx: btnH / 2 }));
    const qt = svgEl(doc, "text", {
      x: qx + 21,
      y: btnY + btnH - 4.8,
      "text-anchor": "middle",
    });
    qt.textContent = "Jump";
    qBtn.append(qt);
    qBtn.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      e.preventDefault();
    });
    qBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideTip();
      ctx.onQuickDispatchLine(isl.line, qBtn);
    });
    contentGroup.append(qBtn);

    if (canEditProj) {
      const eBtn = svgEl(doc, "g", { class: "c-isl-quick c-isl-edit" });
      eBtn.append(
        svgEl(doc, "rect", { x: qx + 46, y: btnY, width: 20, height: btnH, rx: btnH / 2 }),
      );
      appendSvgIcon(doc, eBtn, "edit", qx + 51, btnY + 2.8, 10.5, "c-isl-edit-ic");
      eBtn.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      eBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        hideTip();
        ctx.onEditProject?.(isl.line);
      });
      contentGroup.append(eBtn);
    }

    ig.append(contentGroup);
    islandsLayer.append(ig);

    const nodeIdx = pebbleNodes.length;
    const restoredPinned =
      prevNd !== undefined ? prevNd.pinned : (ctx.savedPositions?.has(isl.line) ?? false);
    /** @type {PebbleNodeRuntime} */
    const nd = {
      id: isl.line,
      isGhost: false,
      x: prevNd !== undefined ? prevNd.x : isl.cx,
      y: prevNd !== undefined ? prevNd.y : isl.cy,
      vx: prevNd !== undefined ? prevNd.vx : 0,
      vy: prevNd !== undefined ? prevNd.vy : 0,
      r: isl.r,
      pinned: restoredPinned,
      pinOrder: prevNd !== undefined ? prevNd.pinOrder : 0,
      hueKey,
      loadRatio,
      hasFail,
      failedCount,
      blockedOnlyCount,
      workingCount: isl.workingCount,
      fullLabel: displayLabel,
      fullMeta,
      labelFontPx,
      nameY,
      metaY,
      nameTxt,
      metaTxt,
      ig,
      surfaceGroup,
      clipPathEl,
      paintGroup,
      fillPath: clipPathEl,
      hitPath,
      outerGroup,
      outerTrack,
      outerHi,
      outerSat,
      outerSatHalo,
      innerRelay,
      innerHi,
      innerSat,
      contentGroup,
      coreY,
      coreR,
    };
    pebbleNodes.push(nd);

    // 4d. Pointer-Captured + Window-Tracked Soft-Body Dragging (rAF-coalesced, fast-flick safe)
    let activePointerId = -1;
    let dragStartClientX = 0;
    let dragStartClientY = 0;
    let grabOffX = 0;
    let grabOffY = 0;
    let dragged = false;

    const onDragMove = (/** @type {PointerEvent} */ e) => {
      if (activePointerId !== e.pointerId || runtime.draggedIdx !== nodeIdx) return;
      if (e.pointerType === "mouse" && e.buttons === 0) {
        endDrag(false);
        return;
      }
      if (!dragged && Math.hypot(e.clientX - dragStartClientX, e.clientY - dragStartClientY) < 5) {
        return;
      }
      if (!dragged) {
        dragged = true;
        runtime.nextPinOrder += 1;
        nd.pinned = true;
        nd.pinOrder = runtime.nextPinOrder;
      }
      hideTip();
      const pt = toSvgCoords(e);
      const spanX = Math.max(1, runtime.bounds.right - runtime.bounds.left);
      const spanY = Math.max(1, runtime.bounds.bottom - runtime.bounds.top);
      const padX = Math.min(nd.r + 4, spanX * 0.45);
      const padY = Math.min(nd.r + 4, spanY * 0.45);
      nd.x = Math.max(
        runtime.bounds.left + padX,
        Math.min(runtime.bounds.right - padX, pt.x + grabOffX),
      );
      nd.y = Math.max(
        runtime.bounds.top + padY,
        Math.min(runtime.bounds.bottom - padY, pt.y + grabOffY),
      );
      nd.vx = 0;
      nd.vy = 0;
      if (reducedMotion) {
        for (let s = 0; s < 6; s++) {
          stepSoftCosmosPhysics(
            runtime.nodes,
            1 / 60,
            { x: runtime.centerX, y: runtime.centerY },
            runtime.bounds,
            { draggedIdx: nodeIdx },
          );
        }
        for (const n of runtime.nodes) {
          n.vx = 0;
          n.vy = 0;
        }
        syncGeometryFrame();
      } else {
        wakePhysics();
      }
    };

    const detachWinDrag = () => {
      if (win === null || typeof win.removeEventListener !== "function") return;
      win.removeEventListener("pointermove", onDragMove);
      win.removeEventListener("pointerup", onDragUp);
      win.removeEventListener("pointercancel", onDragCancel);
      win.removeEventListener("blur", onDragCancel);
    };

    const endDrag = (/** @type {boolean} */ allowClick) => {
      if (activePointerId === -1) return;
      const pid = activePointerId;
      activePointerId = -1;
      detachWinDrag();
      try {
        if (ig.hasPointerCapture?.(pid)) ig.releasePointerCapture(pid);
      } catch {
        // ignore
      }
      if (runtime.draggedIdx === nodeIdx) runtime.draggedIdx = -1;
      ig.classList.remove("is-dragging");
      surfaceGroup.classList.remove("is-dragging");
      applySpotlight();
      if (allowClick && !dragged) {
        hideTip();
        const ib = ig.getBoundingClientRect();
        ctx.onSelectLine(isl.line, { cx: ib.left + ib.width / 2, cy: ib.top + ib.height / 2 });
      } else if (dragged) {
        nd.pinned = true;
        nd.vx = 0;
        nd.vy = 0;
        if (reducedMotion) {
          for (let s = 0; s < 16; s++) {
            const { settled } = stepSoftCosmosPhysics(
              runtime.nodes,
              1 / 60,
              { x: runtime.centerX, y: runtime.centerY },
              runtime.bounds,
            );
            if (settled) break;
          }
          stopPhysicsLoop();
          syncGeometryFrame();
          persistPositions();
        } else {
          pendingPersist = true;
          persistPositions();
          wakePhysics();
        }
      }
    };

    const onDragUp = (/** @type {PointerEvent} */ e) => {
      if (activePointerId === e.pointerId) endDrag(true);
    };
    const onDragCancel = () => endDrag(false);

    ig.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const target = /** @type {Element | null} */ (e.target);
      if (
        target !== null &&
        typeof target.closest === "function" &&
        target.closest(".c-isl-quick") !== null
      ) {
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      // Reorder z-index BEFORE setPointerCapture: DOM re-insertion after capture drops it in Chromium/Safari
      if (ig.nextSibling !== null) islandsLayer.append(ig);
      if (surfaceGroup.nextSibling !== null) surfacesLayer.append(surfaceGroup);
      activePointerId = e.pointerId;
      dragStartClientX = e.clientX;
      dragStartClientY = e.clientY;
      dragged = false;
      const pt = toSvgCoords(e);
      grabOffX = nd.x - pt.x;
      grabOffY = nd.y - pt.y;
      try {
        ig.setPointerCapture?.(e.pointerId);
      } catch {
        // Synthetic test events may lack active pointerId
      }
      runtime.draggedIdx = nodeIdx;
      ig.classList.add("is-dragging");
      surfaceGroup.classList.add("is-dragging");
      applySpotlight();
      if (win !== null && typeof win.addEventListener === "function") {
        win.addEventListener("pointermove", onDragMove);
        win.addEventListener("pointerup", onDragUp);
        win.addEventListener("pointercancel", onDragCancel);
        win.addEventListener("blur", onDragCancel);
      }
    });
    ig.addEventListener("pointermove", onDragMove);
    ig.addEventListener("pointerup", onDragUp);
    ig.addEventListener("pointercancel", onDragCancel);
    ig.addEventListener("lostpointercapture", (e) => {
      if (!isSpuriousLostCapture(e, activePointerId)) onDragCancel();
    });

    const islTipTitle = `${displayLabel}${displayLabel !== isl.line ? ` (${isl.line})` : ""} · ${isl.mode}${isl.team ? " · team" : ""}`;
    const tipStatusBits = [`${isl.seats.length} ${seatUnit}`, `${isl.workingCount} working`];
    if (failedCount > 0) tipStatusBits.push(`${failedCount} failed`);
    if (blockedOnlyCount > 0) tipStatusBits.push(`${blockedOnlyCount} blocked`);
    const islTipSub = `${tipStatusBits.join(" · ")}. Click to open or drag to reposition.`;
    ig.addEventListener("mouseenter", () => {
      runtime.hoveredIdx = nodeIdx;
      runtime.hoverFocus = `line:${isl.line}`;
      surfaceGroup.classList.add("is-hover");
      outerGroup.classList.add("is-hover");
      applySpotlight();
      ctx.onFocusChange(`line:${isl.line}`);
      if (!reducedMotion) wakePhysics();
      if (runtime.draggedIdx < 0) {
        showTipForTarget(
          { x: nd.x - nd.r, y: nd.y - nd.r, w: nd.r * 2, h: nd.r * 2 },
          islTipTitle,
          islTipSub,
        );
      }
    });
    ig.addEventListener("mouseleave", () => {
      hideTip();
      surfaceGroup.classList.remove("is-hover");
      outerGroup.classList.remove("is-hover");
      if (runtime.hoveredIdx === nodeIdx) runtime.hoveredIdx = -1;
      if (runtime.hoverFocus === `line:${isl.line}`) runtime.hoverFocus = null;
      applySpotlight();
      ctx.onFocusChange(runtime.pinnedFocus);
      if (!reducedMotion) wakePhysics();
    });
  });

  // 5. Compact "+ New line" Dashed Soft Pebble Island
  if (lay.addGhost !== null && typeof ctx.onCreateProject === "function") {
    const gh = lay.addGhost;
    const prevGhost = prevNodesById.get("__add_ghost__");
    const gg = svgEl(doc, "g", { class: "c-island c-ghost-island", "data-cosmos-add": "1" });
    const fillPath = svgEl(doc, "path", { class: "c-ghost-pebble" });
    const contentGroup = svgEl(doc, "g", { class: "c-isl-content" });
    appendSvgIcon(doc, contentGroup, "plus", -9, -18, 18, "c-ghost-ic");
    const gl = svgEl(doc, "text", {
      x: 0,
      y: 12,
      "text-anchor": "middle",
      class: "c-isl-name c-ghost-lbl",
    });
    gl.textContent = "New line";
    const gs = svgEl(doc, "text", {
      x: 0,
      y: 25,
      "text-anchor": "middle",
      class: "c-isl-meta",
    });
    gs.textContent = "Workspace";
    contentGroup.append(gl, gs);
    gg.append(fillPath, contentGroup);
    islandsLayer.append(gg);

    const dummyGroup = svgEl(doc, "g", {});
    const dummyEl = svgEl(doc, "path", {});
    const ghostNd = {
      id: "__add_ghost__",
      isGhost: true,
      x: prevGhost !== undefined ? prevGhost.x : gh.cx,
      y: prevGhost !== undefined ? prevGhost.y : gh.cy,
      vx: prevGhost !== undefined ? prevGhost.vx : 0,
      vy: prevGhost !== undefined ? prevGhost.vy : 0,
      r: gh.r,
      pinned:
        prevGhost !== undefined
          ? prevGhost.pinned
          : (ctx.savedPositions?.has("__add_ghost__") ?? false),
      pinOrder: prevGhost !== undefined ? prevGhost.pinOrder : 0,
      hueKey: "slate",
      loadRatio: null,
      hasFail: false,
      failedCount: 0,
      blockedOnlyCount: 0,
      workingCount: 0,
      fullLabel: "",
      fullMeta: "",
      labelFontPx: 10.5,
      nameY: 0,
      metaY: 0,
      nameTxt: null,
      metaTxt: null,
      ig: gg,
      surfaceGroup: dummyGroup,
      clipPathEl: dummyEl,
      paintGroup: dummyGroup,
      fillPath,
      hitPath: dummyEl,
      outerGroup: dummyGroup,
      outerTrack: dummyEl,
      outerHi: dummyEl,
      outerSat: dummyEl,
      outerSatHalo: dummyEl,
      innerRelay: dummyGroup,
      innerHi: dummyEl,
      innerSat: dummyEl,
      contentGroup,
      coreY: 0,
      coreR: 16,
    };
    pebbleNodes.push(ghostNd);

    gg.addEventListener("click", (ev) => {
      ev.stopPropagation();
      hideTip();
      ctx.onCreateProject?.();
    });
    gg.addEventListener("mouseenter", () =>
      showTipForTarget(
        { x: ghostNd.x - ghostNd.r, y: ghostNd.y - ghostNd.r, w: ghostNd.r * 2, h: ghostNd.r * 2 },
        "New line",
        "Create a separate line workspace",
      ),
    );
    gg.addEventListener("mouseleave", hideTip);
  }

  // Background click clears pinned spotlight; SVG mouseleave clears stale hover dim (#568)
  svg.addEventListener("click", () => {
    if (runtime.pinnedFocus !== null) {
      runtime.pinnedFocus = null;
      applySpotlight();
      ctx.onFocusChange(null);
      if (!reducedMotion) wakePhysics();
    }
  });
  svg.addEventListener("mouseleave", () => {
    hideTip();
    if (runtime.hoveredIdx >= 0 || runtime.hoverFocus !== null) {
      runtime.hoveredIdx = -1;
      runtime.hoverFocus = null;
      applySpotlight();
      ctx.onFocusChange(runtime.pinnedFocus);
      if (!reducedMotion) wakePhysics();
    }
  });

  // Pre-settle initial un-persisted mount synchronously (full settle under prefers-reduced-motion)
  if (
    prevRuntime === undefined &&
    (ctx.savedPositions?.size ?? 0) === 0 &&
    pebbleNodes.length > 1
  ) {
    const preSteps = reducedMotion ? 120 : 24;
    for (let s = 0; s < preSteps; s++) {
      const { settled } = stepSoftCosmosPhysics(
        pebbleNodes,
        1 / 60,
        { x: lay.centerX, y: lay.centerY },
        lay.bounds,
      );
      if (settled) break;
    }
    if (reducedMotion) {
      stopPhysicsLoop();
    }
  }

  COSMOS_RUNTIMES.set(stageEl, runtime);
  stageEl.replaceChildren(svg);
  syncGeometryFrame();
  applySpotlight();

  // Keep playable cosmos filling 100% of viewport when window resizes
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(() => {
      if (
        runtime.destroyed ||
        runtime.draggedIdx >= 0 ||
        runtime.draggedResId !== null ||
        svg.isConnected === false
      ) {
        return;
      }
      const cw = Math.round(viewportEl.clientWidth || 0);
      const ch = Math.round(viewportEl.clientHeight || 0);
      if (cw < 400 || ch < 260) return;
      if (Math.abs(cw - rawVpW) >= 24 || Math.abs(ch - rawVpH) >= 24) {
        ro.disconnect();
        renderConstellationCosmos(ctx);
      }
    });
    ro.observe(viewportEl);
    runtime.resizeObs = ro;
  }

  if (
    !reducedMotion &&
    pebbleNodes.some((n) => Math.hypot(n.vx, n.vy) >= SOFT_COSMOS_CONFIG.SLEEP_VEL)
  ) {
    wakePhysics();
  }
}
