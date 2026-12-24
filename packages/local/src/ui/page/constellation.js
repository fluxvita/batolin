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
  polygonToFilletedPath,
  SOFT_COSMOS_CONFIG,
  stateClass,
  stepSoftCosmosPhysics,
} from "./graph.js";
import { appendSvgIcon, deviceIconName, hostIconName } from "./icons.js";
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

/** @param {string | undefined} c */
function hueOf(c) {
  return MORANDI_HUES[/** @type {keyof typeof MORANDI_HUES} */ (c ?? "sky")] ?? MORANDI_HUES.sky;
}

/** @param {string} st */
function dotColor(st) {
  return st === "working"
    ? "#0284c7"
    : st === "blocked"
      ? "#d97706"
      : st === "failed"
        ? "#dc2626"
        : st === "idle"
          ? "#059669"
          : "#94a3b8";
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
 * @typedef {{
 *   id: string,
 *   isGhost: boolean,
 *   x: number, y: number, vx: number, vy: number, r: number,
 *   hueKey: string,
 *   loadRatio: number,
 *   hasFail: boolean,
 *   blockedCount: number,
 *   workingCount: number,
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
 *   svg: SVGElement,
 *   islandsLayer: SVGElement,
 *   width: number,
 *   height: number,
 *   centerX: number,
 *   centerY: number,
 *   bounds: { left: number, right: number, top: number, bottom: number },
 *   nodes: PebbleNodeRuntime[],
 *   tetherEls: { el: SVGElement, line: string, resourceId: string, kind: "device" | "quota" }[],
 *   resEls: { el: SVGElement, id: string, x: number, y: number, baseX: number, baseY: number, w: number, h: number }[],
 *   rafId: number,
 *   lastTs: number,
 *   draggedIdx: number,
 *   draggedResId: string | null,
 *   hoveredIdx: number,
 *   pinnedFocus: string | null,
 *   hoverFocus: string | null,
 *   resizeObs: ResizeObserver | null,
 *   destroyed: boolean,
 * }} CosmosRuntime
 */

/** @type {WeakMap<HTMLElement, CosmosRuntime>} */
const COSMOS_RUNTIMES = new WeakMap();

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
      prevRuntime.destroyed = true;
      prevRuntime.resizeObs?.disconnect();
      if (prevRuntime.rafId !== 0 && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(prevRuntime.rafId);
      }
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
    prevRuntime.destroyed = true;
    prevRuntime.resizeObs?.disconnect();
    if (prevRuntime.rafId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(prevRuntime.rafId);
    }
  }

  /** @param {{ clientX: number, clientY: number }} pt @param {string} title @param {string} sub */
  const showTipAt = (pt, title, sub) => {
    const r = viewportEl.getBoundingClientRect();
    tooltipEl.replaceChildren(
      te(doc, "div", title, { className: "tt-head" }),
      te(doc, "div", sub, { className: "tt-sub" }),
    );
    tooltipEl.hidden = false;
    const tw = tooltipEl.offsetWidth || 230;
    const th = tooltipEl.offsetHeight || 50;
    const x = Math.min(Math.max(10, pt.clientX - r.left + 14), Math.max(10, r.width - tw - 12));
    const preferAbove = pt.clientY - r.top > r.height * 0.56;
    const rawY = preferAbove ? pt.clientY - r.top - th - 14 : pt.clientY - r.top + 14;
    const y = Math.min(Math.max(10, rawY), Math.max(10, r.height - th - 10));
    if (tooltipEl.style !== undefined) {
      tooltipEl.style.left = `${Math.round(x)}px`;
      tooltipEl.style.top = `${Math.round(y)}px`;
    }
  };
  const hideTip = () => {
    tooltipEl.hidden = true;
  };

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

  /** @type {CosmosRuntime["tetherEls"]} */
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
    draggedIdx: -1,
    draggedResId: null,
    hoveredIdx: -1,
    pinnedFocus: prevRuntime?.pinnedFocus ?? null,
    hoverFocus: ctx.focusKey,
    resizeObs: null,
    destroyed: false,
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
    if (runtime.draggedIdx >= 0) return -1;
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
      if (nd.isGhost) {
        nd.fillPath.setAttribute("d", pathD);
      } else {
        nd.clipPathEl.setAttribute("d", pathD);
        nd.paintGroup.setAttribute("transform", txStr);
        nd.hitPath.setAttribute("d", pathD);
      }
      nd.contentGroup.setAttribute("transform", txStr);

      if (!nd.isGhost) {
        const exp = analyzeCoastlineExposure(i, runtime.nodes, runtime.bounds);
        const isEnclosed = exp.mode === "enclosed";

        nd.outerGroup.classList.toggle("is-enclosed", isEnclosed);
        if (!isEnclosed) {
          const trackD = arcPathD(nd.x, nd.y, exp.orbitR, exp.startRad, exp.endRad);
          nd.outerTrack.setAttribute("d", trackD);
          const span = exp.endRad - exp.startRad;
          const hiSpan = Math.max(0.18, span * Math.min(0.72, Math.max(0.24, nd.loadRatio)));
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
          const inSpan = Math.PI * (0.45 + Math.min(1, nd.loadRatio) * 0.78);
          const inStart = -Math.PI * 0.85;
          const inEnd = inStart + inSpan;
          nd.innerHi.setAttribute("d", arcPathD(0, nd.coreY, nd.coreR, inStart, inEnd));
          nd.innerSat.setAttribute("cx", (Math.cos(inEnd) * nd.coreR).toFixed(1));
          nd.innerSat.setAttribute("cy", (nd.coreY + Math.sin(inEnd) * nd.coreR).toFixed(1));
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
      t.el.setAttribute("d", cosmosTetherPath(sx, sy, tx, ty, t.kind));
    }
  };

  let pendingPersist = false;
  const wakePhysics = () => {
    if (runtime.destroyed || runtime.rafId !== 0 || typeof requestAnimationFrame !== "function") {
      return;
    }
    runtime.lastTs = 0;
    let syncDepth = 0;
    const tick = (/** @type {number} */ ts) => {
      if (runtime.destroyed || runtime.svg.isConnected === false) {
        runtime.rafId = 0;
        return;
      }
      const validTs = typeof ts === "number" && Number.isFinite(ts);
      const dt = !validTs || runtime.lastTs === 0 ? 1 / 60 : (ts - runtime.lastTs) / 1000;
      if (validTs) runtime.lastTs = ts;
      const { settled } = stepSoftCosmosPhysics(
        runtime.nodes,
        dt,
        { x: runtime.centerX, y: runtime.centerY },
        runtime.bounds,
        {
          draggedIdx: runtime.draggedIdx,
          breatheIdx: activeBreatheIdx(),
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
        runtime.rafId = 0;
        return;
      }
      runtime.rafId = requestAnimationFrame(tick);
    };
    runtime.rafId = requestAnimationFrame(tick);
  };

  // 2. Resource Tether Arcs (hidden at rest; illuminated dashed on hover/select/drag)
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
    tetherEls.push({ el: pathEl, line: t.line, resourceId: t.resourceId, kind: t.kind });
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
    nm.textContent = visible(clip(res.label, 16));
    rg.append(nm);

    const lineUnit = res.lines.length === 1 ? "line" : "lines";
    const sub = svgEl(doc, "text", { x: res.x + 27, y: res.y + 35, class: "c-res-sub" });
    sub.textContent =
      res.kind === "device"
        ? `${res.lines.length} ${lineUnit} · ${res.sub}`
        : `${res.sub} · ${res.lines.length} ${lineUnit}`;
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
      res.kind === "quota" && res.level === "at"
        ? `${res.label} · ${res.sub} quota full`
        : `${res.label} (${res.sub})`;
    rg.addEventListener("mouseenter", (e) => {
      if (runtime.draggedIdx >= 0 || runtime.draggedResId !== null) return;
      runtime.hoverFocus = res.id;
      applySpotlight();
      ctx.onFocusChange(res.id);
      showTipAt(e, tipTitle, `Lines: ${lineDesc} · Drag to reposition`);
    });
    rg.addEventListener("mousemove", (e) => {
      if (runtime.draggedIdx < 0 && runtime.draggedResId === null) {
        showTipAt(e, tipTitle, `Lines: ${lineDesc} · Drag to reposition`);
      }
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
      if (resMoveRaf === 0 && typeof requestAnimationFrame === "function") {
        resMoveRaf = requestAnimationFrame(flushResPos);
      } else if (typeof requestAnimationFrame !== "function") {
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
    rg.addEventListener("lostpointercapture", onResCancel);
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
    const hasFail = isl.seats.some((s) => stateClass(s["state"]) === "failed");
    const defaultHue = MORANDI_HUE_KEYS[islIdx % MORANDI_HUE_KEYS.length] ?? "sky";
    const hueKey = isl.color && Object.hasOwn(MORANDI_HUES, isl.color) ? isl.color : defaultHue;
    const hue = hueOf(hueKey);
    const lv =
      PEBBLE_LIGHT_VARIANTS[islIdx % PEBBLE_LIGHT_VARIANTS.length] ?? PEBBLE_LIGHT_VARIANTS[0];
    const orbitColor = hasFail ? "#dc2626" : isl.blockedCount > 0 ? "#e59e12" : hue.hi;
    const loadRatio =
      isl.totalTasks > 0
        ? Math.max(0.24, Math.min(1, isl.doneTasks / isl.totalTasks))
        : isl.blockedCount > 0
          ? 0.56
          : isl.workingCount > 0
            ? Math.min(0.82, 0.34 + isl.workingCount * 0.14)
            : 0.24;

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
        isl.blockedCount > 0 ? "has-needs" : "",
        hasFail ? "has-fail" : "",
        isl.workingCount > 0 ? "is-alive" : "",
        ctx.animateEnter ? "is-entering" : "",
      ]
        .filter(Boolean)
        .join(" "),
      "data-const-line": isl.line,
    });
    ig.style?.setProperty?.("--drag-stroke", hue.dragStroke);
    if (ctx.animateEnter) {
      ig.style?.setProperty?.("--stagger", `${islIdx * 34}ms`);
    }

    // 4a. Adaptive Open Outer Star-Orbit (floats +10px outside free coastline; fades to 0 when enclosed)
    const outerGroup = svgEl(doc, "g", {
      class: "c-isl-outer-orbit",
      "data-pebble-orbit": isl.line,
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
      opacity: isl.workingCount > 0 || isl.blockedCount > 0 ? "0.22" : "0",
      class: isl.workingCount > 0 ? "c-sat-pulse" : "c-orbit-sat-halo",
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

    // 4c. Island Interior Group (translated live to `(x, y)` every frame)
    const contentGroup = svgEl(doc, "g", { class: "c-isl-content" });
    const R = isl.r;
    const isSmall = R <= 58;
    const coreY = isSmall ? -16 : -Math.round(R * 0.29);
    const coreR = isSmall ? 14 : Math.max(18, Math.round(R * 0.32));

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

    // Orbiting seat status dots inside the upper core
    const nonHub = isl.seats.filter((s) => String(s["seat"]) !== isl.hubName);
    if (nonHub.length > 0) {
      const shown = nonHub.slice(0, 10);
      shown.forEach((s, i) => {
        const a = -Math.PI / 2 + (i / Math.max(1, shown.length)) * Math.PI * 2;
        const ox = Math.cos(a) * coreR;
        const oy = coreY + Math.sin(a) * coreR;
        const st = stateClass(s["state"]);
        if (st === "blocked" || st === "failed") {
          contentGroup.append(
            svgEl(doc, "circle", {
              cx: ox.toFixed(1),
              cy: oy.toFixed(1),
              r: 5.5,
              fill: "none",
              stroke: dotColor(st),
              "stroke-width": 1.15,
            }),
          );
        }
        contentGroup.append(
          svgEl(doc, "circle", {
            cx: ox.toFixed(1),
            cy: oy.toFixed(1),
            r: st === "idle" ? 3 : 3.5,
            fill: dotColor(st),
          }),
        );
      });
    }

    // Center hub emblem (dark-ink octagon + amber core for star; monochrome star for mesh)
    if (isl.mode === "star") {
      contentGroup.append(
        svgEl(doc, "polygon", {
          points: octagonPoints(-8.5, coreY - 8.5, 17, 17, 4.8),
          fill: "#1e2430",
        }),
      );
      contentGroup.append(svgEl(doc, "circle", { cx: 0, cy: coreY, r: 3.1, fill: "#f5b82e" }));
    } else {
      contentGroup.append(
        svgEl(doc, "polygon", {
          points: `0,${coreY - 7} 2.1,${coreY - 2.1} 7,${coreY} 2.1,${coreY + 2.1} 0,${coreY + 7} -2.1,${coreY + 2.1} -7,${coreY} -2.1,${coreY - 2.1}`,
          fill: hue.hubAccent,
          opacity: isl.seats.length === 0 ? "0.55" : "0.88",
        }),
      );
    }

    // Attention badge tucked cleanly inside upper-right quadrant
    if (isl.blockedCount > 0) {
      const bg = svgEl(doc, "g", { class: `c-isl-badge${hasFail ? " is-bad" : ""}` });
      const bx = Math.round(R * 0.28);
      const by = -Math.round(R * 0.52);
      bg.append(svgEl(doc, "rect", { x: bx - 22, y: by - 9, width: 52, height: 17, rx: 8.5 }));
      const bt = svgEl(doc, "text", { x: bx + 4, y: by + 3, "text-anchor": "middle" });
      bt.textContent = `${isl.blockedCount} blocked`;
      bg.append(bt);
      contentGroup.append(bg);
    }

    // Line Title + Seat Summary + Quick Action anchored cleanly inside lower interior
    const nameY = isSmall ? 6 : Math.round(R * 0.19);
    const metaY = nameY + (isSmall ? 12.5 : 13.5);
    const btnY = metaY + (isSmall ? 5.5 : 6.5);

    const displayLabel = isl.displayName && isl.displayName !== "" ? isl.displayName : isl.line;
    const labelFontPx = isSmall ? 10.5 : 12;
    const nameTxt = svgEl(doc, "text", {
      x: 0,
      y: nameY,
      "text-anchor": "middle",
      class: `c-isl-name${isSmall ? " is-sm" : ""}`,
    });
    nameTxt.textContent = visible(fitPebbleLabel(displayLabel, R, labelFontPx));
    contentGroup.append(nameTxt);

    const seatUnit = isl.seats.length === 1 ? "seat" : "seats";
    const metaBits = [`${isl.seats.length} ${seatUnit}`];
    if (isl.workingCount > 0) metaBits.push(`${isl.workingCount} busy`);
    if (isl.waitCount > 0) metaBits.push(`${isl.waitCount} wait`);
    const metaTxt = svgEl(doc, "text", {
      x: 0,
      y: metaY,
      "text-anchor": "middle",
      class: "c-isl-meta",
    });
    metaTxt.textContent = metaBits.join(" · ");
    contentGroup.append(metaTxt);

    const canEditProj = typeof ctx.onEditProject === "function";
    const qx = canEditProj ? -32 : -21;
    const qBtn = svgEl(doc, "g", { class: "c-isl-quick cc-quick-btn" });
    qBtn.append(svgEl(doc, "rect", { x: qx, y: btnY, width: 42, height: 17, rx: 8.5 }));
    const qt = svgEl(doc, "text", { x: qx + 21, y: btnY + 11.5, "text-anchor": "middle" });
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
      eBtn.append(svgEl(doc, "rect", { x: qx + 46, y: btnY, width: 20, height: 17, rx: 8.5 }));
      appendSvgIcon(doc, eBtn, "edit", qx + 51, btnY + 3.2, 10.5, "c-isl-edit-ic");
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
    /** @type {PebbleNodeRuntime} */
    const nd = {
      id: isl.line,
      isGhost: false,
      x: prevNd !== undefined ? prevNd.x : isl.cx,
      y: prevNd !== undefined ? prevNd.y : isl.cy,
      vx: prevNd !== undefined ? prevNd.vx : 0,
      vy: prevNd !== undefined ? prevNd.vy : 0,
      r: isl.r,
      hueKey,
      loadRatio,
      hasFail,
      blockedCount: isl.blockedCount,
      workingCount: isl.workingCount,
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
      dragged = true;
      hideTip();
      const pt = toSvgCoords(e);
      const pad = nd.r * 0.65;
      nd.x = Math.max(
        runtime.bounds.left + pad,
        Math.min(runtime.bounds.right - pad, pt.x + grabOffX),
      );
      nd.y = Math.max(
        runtime.bounds.top + pad,
        Math.min(runtime.bounds.bottom - pad, pt.y + grabOffY),
      );
      nd.vx = 0;
      nd.vy = 0;
      wakePhysics();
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
        pendingPersist = true;
        persistPositions();
        wakePhysics();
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
    ig.addEventListener("lostpointercapture", onDragCancel);

    const islTipTitle = `${displayLabel}${displayLabel !== isl.line ? ` (${isl.line})` : ""} · ${isl.mode}${isl.team ? " · team" : ""}`;
    const islTipSub = `${isl.seats.length} ${seatUnit} · ${isl.workingCount} working · ${isl.blockedCount} blocked. Click to open or drag to reposition.`;
    ig.addEventListener("mouseenter", (e) => {
      runtime.hoveredIdx = nodeIdx;
      runtime.hoverFocus = `line:${isl.line}`;
      surfaceGroup.classList.add("is-hover");
      outerGroup.classList.add("is-hover");
      applySpotlight();
      ctx.onFocusChange(`line:${isl.line}`);
      wakePhysics();
      if (runtime.draggedIdx < 0) showTipAt(e, islTipTitle, islTipSub);
    });
    ig.addEventListener("mousemove", (e) => {
      if (runtime.draggedIdx < 0) showTipAt(e, islTipTitle, islTipSub);
    });
    ig.addEventListener("mouseleave", () => {
      hideTip();
      surfaceGroup.classList.remove("is-hover");
      outerGroup.classList.remove("is-hover");
      if (runtime.hoveredIdx === nodeIdx) runtime.hoveredIdx = -1;
      if (runtime.hoverFocus === `line:${isl.line}`) runtime.hoverFocus = null;
      applySpotlight();
      ctx.onFocusChange(runtime.pinnedFocus);
      wakePhysics();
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
    pebbleNodes.push({
      id: "__add_ghost__",
      isGhost: true,
      x: prevGhost !== undefined ? prevGhost.x : gh.cx,
      y: prevGhost !== undefined ? prevGhost.y : gh.cy,
      vx: prevGhost !== undefined ? prevGhost.vx : 0,
      vy: prevGhost !== undefined ? prevGhost.vy : 0,
      r: gh.r,
      hueKey: "slate",
      loadRatio: 0,
      hasFail: false,
      blockedCount: 0,
      workingCount: 0,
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
    });

    gg.addEventListener("click", (ev) => {
      ev.stopPropagation();
      hideTip();
      ctx.onCreateProject?.();
    });
    gg.addEventListener("mouseenter", (e) =>
      showTipAt(e, "New line", "Create a separate line workspace"),
    );
    gg.addEventListener("mouseleave", hideTip);
  }

  // Background click clears pinned spotlight; SVG mouseleave clears stale hover dim (#568)
  svg.addEventListener("click", () => {
    if (runtime.pinnedFocus !== null) {
      runtime.pinnedFocus = null;
      applySpotlight();
      ctx.onFocusChange(null);
      wakePhysics();
    }
  });
  svg.addEventListener("mouseleave", () => {
    hideTip();
    if (runtime.hoveredIdx >= 0 || runtime.hoverFocus !== null) {
      runtime.hoveredIdx = -1;
      runtime.hoverFocus = null;
      applySpotlight();
      ctx.onFocusChange(runtime.pinnedFocus);
      wakePhysics();
    }
  });

  // Pre-settle a few micro-steps on initial un-persisted mount so fresh clusters start snugly docked
  if (
    prevRuntime === undefined &&
    (ctx.savedPositions?.size ?? 0) === 0 &&
    pebbleNodes.length > 1
  ) {
    for (let s = 0; s < 24; s++) {
      const { settled } = stepSoftCosmosPhysics(
        pebbleNodes,
        1 / 60,
        { x: lay.centerX, y: lay.centerY },
        lay.bounds,
      );
      if (settled) break;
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

  if (pebbleNodes.some((n) => Math.hypot(n.vx, n.vy) >= SOFT_COSMOS_CONFIG.SLEEP_VEL)) {
    wakePhysics();
  }
}
