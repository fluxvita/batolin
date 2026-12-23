// batolin ui's unified Spatial Workspace Renderer (Non-Flowchart Spatial Instrument):
//   - initAmbientCanvas: World-space Fluxvita yellow-to-blue aura + dot-matrix / ASCII grid that
//     pans and zooms smoothly in lockstep with the camera.
//   - initCanvasPanZoom: Infinite camera controller (pan, trackpad scroll/pinch, Space-hold pan,
//     Shift/Select-mode marquee box selection, MiniMap teleport, & semantic zoom-out).
//   - renderTriageDock: Floating Multi-Decision Triage Deck (handles 1..N blockers + cross-line).
//   - renderPermissionInspector: Live Governance & Dry-Run Policy Inspector for Permission Lens.
//   - renderTerritoryCanvas: Differentiated non-flowchart node grammar (YOU medallion, octagonal
//     Hub core, capsule seat pods, chevron signal intake wedges, radial swarm clusters, curved
//     cross-user security membranes + airlock valves), 60fps universal drag, smart snap guides,
//     port drag-to-connect, live Permission Lens X-Ray, and interactive MiniMap.
//   - renderConstellationCosmos: Unified Spatial Multi-Line Orbital Cosmos with concentric line
//     radar islands tethered to a Shared Physical Machine & Account Quota Resource Spine!
//   - renderTimelineRail: Single-Line & Multi-Line Parallel Task Timeline with conditional release.
//
// Pure DOM & SVG node construction (createElementNS) — zero string-to-HTML, 100% CSP compliant.

import {
  appendSvgPeekingAvatar,
  createAvatarMedallion,
  getAvatarRevision,
  getSeatAvatar,
} from "./avatars.js";
import { keyedList } from "./dom.js";
import {
  clip,
  constellationLayout,
  contextHealth,
  hostCapabilities,
  isSeatUnreadCompletion,
  matchIdeActivityForDecision,
  seatBackground,
  seatCompletion,
  seatGroup,
  seatTitle,
  stateClass,
  territoryLayout,
} from "./graph.js";
import {
  appendSvgIcon,
  appendSvgRescueFlame,
  deviceIconName,
  hostIconName,
  iconEl,
} from "./icons.js";
import { textElement, visible } from "./text.js";
import {
  accountQuotaPools,
  activeFlowEdges,
  agoText,
  attentionItems,
  clock,
  conditionalTasks,
  descendants,
  deviceCoverage,
  dryRunDispatch,
  evaluatePermissions,
  extractSeatArtifacts,
  extractSeatEphemeral,
  extractWorktreeStatus,
  isThreadRelevantToMe,
  openGates,
  rootOf,
  taskTreeSummary,
  threadOrder,
} from "./threads.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/** @type {Record<string, string>} */
export const SEAT_STATE_TEXT = {
  working: "运行",
  running: "运行",
  idle: "空闲",
  blocked: "阻塞",
  failed: "失败",
  start_failed: "启败",
  starting: "启动",
  stopped: "已停",
  unknown: "离线",
};

/**
 * Honest copyable host-attach command for local or remote seats.
 * @param {string} seat
 * @param {Record<string, unknown> | undefined} obj
 */
export function attachCommandFor(seat, obj) {
  const dev = typeof obj?.["device_name"] === "string" ? obj["device_name"] : null;
  if (dev !== null) return `ssh ${dev} 'batolin attach ${seat}'`;
  return `batolin attach ${seat}`;
}

/** @param {Document} doc @param {string} tag @param {unknown} text @param {{ className?: string }} [o] */
const te = (doc, tag, text, o) => textElement(doc, tag, text, o);

/** @param {Document} doc @param {string} tag @param {Record<string, string | number>} attrs */
function svgEl(doc, tag, attrs) {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** Whether the user prefers reduced motion. */
export function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Captures screen-space rects of SVG seats, pools, and enclosures before a structural layout change
 * (pool expand/collapse, §6.2 blackbox <-> transparent) for native zero-dep FLIP transitions.
 * @param {HTMLElement} hostEl
 * @returns {Map<string, DOMRect>}
 */
export function captureSvgRects(hostEl) {
  /** @type {Map<string, DOMRect>} */
  const map = new Map();
  for (const node of hostEl.querySelectorAll("[data-seat], [data-pool-key], [data-encl]")) {
    const k =
      node.getAttribute("data-seat") !== null
        ? `seat:${node.getAttribute("data-seat")}`
        : node.getAttribute("data-pool-key") !== null
          ? `pool:${node.getAttribute("data-pool-key")}`
          : `encl:${node.getAttribute("data-encl")}`;
    map.set(k, node.getBoundingClientRect());
  }
  return map;
}

/**
 * Plays smooth native FLIP animations on moved or newly-unfurled SVG elements after re-render.
 * @param {HTMLElement} hostEl
 * @param {Map<string, DOMRect>} before
 * @param {{ x: number, y: number } | null} [origin]
 */
export function playSvgFlip(hostEl, before, origin = null) {
  if (prefersReducedMotion() || before.size === 0) return;
  for (const node of hostEl.querySelectorAll("[data-seat], [data-pool-key], [data-encl]")) {
    if (typeof node.animate !== "function") continue;
    const isSeatEl = node.getAttribute("data-seat") !== null;
    const isPoolEl = node.getAttribute("data-pool-key") !== null;
    const k = isSeatEl
      ? `seat:${node.getAttribute("data-seat")}`
      : isPoolEl
        ? `pool:${node.getAttribute("data-pool-key")}`
        : `encl:${node.getAttribute("data-encl")}`;
    const after = node.getBoundingClientRect();
    const prev = before.get(k);
    if (prev !== undefined) {
      const dx = prev.left - after.left;
      const dy = prev.top - after.top;
      if (Math.hypot(dx, dy) < 2) continue;
      node.animate(
        [
          { transform: `translate(${Math.round(dx)}px, ${Math.round(dy)}px)` },
          { transform: "translate(0px, 0px)" },
        ],
        { duration: 290, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    } else if (origin !== null && (isSeatEl || isPoolEl)) {
      const dx = origin.x - (after.left + after.width / 2);
      const dy = origin.y - (after.top + after.height / 2);
      node.animate(
        [
          {
            transform: `translate(${Math.round(dx * 0.55)}px, ${Math.round(dy * 0.55)}px) scale(0.84)`,
            opacity: 0,
          },
          { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
        ],
        { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    } else if (!isSeatEl && !isPoolEl) {
      node.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 240,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      });
    }
  }
}

/**
 * Emits a crisp expanding confirmation/arrival ripple ring + seat bloom on the persistent FX layer
 * (`#canvas-fx-layer`), completely immune to WebSocket SVG redraws!
 * @param {SVGElement | null} fxSvg
 * @param {import("./graph.js").TerritoryLayout | null} lay
 * @param {string} seatName
 * @param {"blue" | "gold"} [tone]
 */
export function emitTargetRipple(fxSvg, lay, seatName, tone = "blue") {
  if (prefersReducedMotion() || fxSvg === null || lay === null) return;
  const b = lay.anchors.get(seatName);
  if (b === undefined) return;
  const doc = fxSvg.ownerDocument;
  const ring = svgEl(doc, "circle", {
    cx: Math.round(b.x + b.w / 2),
    cy: Math.round(b.y + b.h / 2),
    r: Math.round(Math.max(b.w, b.h) * 0.28),
    class: `t-ripple-ring${tone === "gold" ? " is-gold" : ""}`,
  });
  const bloom = svgEl(doc, "rect", {
    x: Math.round(b.x - 2),
    y: Math.round(b.y - 2),
    width: Math.round(b.w + 4),
    height: Math.round(b.h + 4),
    rx: 9,
    class: `fx-seat-bloom${tone === "gold" ? " is-gold" : ""}`,
  });
  fxSvg.append(ring, bloom);
  setTimeout(() => {
    ring.remove();
    bloom.remove();
  }, 680);
}

/**
 * Launches a luminous cometary signal pulse + glowing trajectory arc on the persistent FX layer
 * (`#canvas-fx-layer`) between two anchors (`__person__` or seat -> target seat), ending with
 * a blooming arrival ripple! Immune to WebSocket re-renders so send animations NEVER drop!
 * @param {SVGElement | null} fxSvg
 * @param {import("./graph.js").TerritoryLayout | null} lay
 * @param {string} fromKey
 * @param {string} toKey
 * @param {"gold" | "blue"} [tone]
 */
export function launchSignalPulse(fxSvg, lay, fromKey, toKey, tone = "blue") {
  if (prefersReducedMotion() || fxSvg === null || lay === null) return;
  const a = lay.anchors.get(fromKey);
  const b = lay.anchors.get(toKey);
  if (a === undefined || b === undefined) return;
  const doc = fxSvg.ownerDocument;
  if (fxSvg.querySelector("#bat-fx-grad") === null) {
    const defs = svgEl(doc, "defs", {});
    const g = svgEl(doc, "linearGradient", {
      id: "bat-fx-grad",
      x1: "0%",
      y1: "0%",
      x2: "100%",
      y2: "0%",
    });
    g.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": "#38bdf8" }),
      svgEl(doc, "stop", { offset: "55%", "stop-color": "#0ea5e9" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": "#f5b82e" }),
    );
    defs.append(g);
    fxSvg.prepend(defs);
  }
  const sx = a.x + a.w / 2;
  const sy = a.y + a.h / 2;
  const ex = b.x + b.w / 2;
  const ey = b.y + b.h / 2;
  const mx = (sx + ex) / 2;
  const my = Math.min(sy, ey) - Math.max(32, Math.abs(ex - sx) * 0.14);
  const d = `M ${Math.round(sx)} ${Math.round(sy)} Q ${Math.round(mx)} ${Math.round(my)} ${Math.round(ex)} ${Math.round(ey)}`;
  const isGold = tone === "gold";
  const trail = svgEl(doc, "path", {
    d,
    class: `fx-trail${isGold ? " is-gold" : ""}`,
  });
  const halo = svgEl(doc, "circle", {
    cx: sx,
    cy: sy,
    r: 11,
    class: `fx-bead-halo${isGold ? " is-gold" : ""}`,
  });
  const bead = svgEl(doc, "circle", {
    cx: sx,
    cy: sy,
    r: 5.5,
    class: `fx-bead${isGold ? " is-gold" : ""}`,
  });
  fxSvg.append(trail, halo, bead);
  const svgPath = /** @type {SVGPathElement} */ (trail);
  const total = typeof svgPath.getTotalLength === "function" ? svgPath.getTotalLength() : 0;
  if (total <= 1) {
    trail.remove();
    halo.remove();
    bead.remove();
    emitTargetRipple(fxSvg, lay, toKey, tone);
    return;
  }
  trail.setAttribute("stroke-dasharray", `${total.toFixed(1)} ${total.toFixed(1)}`);
  trail.setAttribute("stroke-dashoffset", total.toFixed(1));
  const t0 = performance.now();
  const dur = 480;
  let rippled = false;
  const tick = (/** @type {number} */ now) => {
    const p = Math.min(1, (now - t0) / dur);
    const e = 1 - (1 - p) ** 3;
    const pt = svgPath.getPointAtLength(total * e);
    const cx = String(Math.round(pt.x));
    const cy = String(Math.round(pt.y));
    bead.setAttribute("cx", cx);
    bead.setAttribute("cy", cy);
    halo.setAttribute("cx", cx);
    halo.setAttribute("cy", cy);
    trail.setAttribute("stroke-dashoffset", (total * (1 - e)).toFixed(1));
    const fade = p > 0.78 ? Math.max(0, (1 - p) / 0.22) : 1;
    bead.setAttribute("opacity", fade.toFixed(2));
    halo.setAttribute("opacity", fade.toFixed(2));
    trail.setAttribute("opacity", (p > 0.65 ? Math.max(0, (1 - p) / 0.35) : 0.88).toFixed(2));
    if (p >= 0.88 && !rippled) {
      rippled = true;
      emitTargetRipple(fxSvg, lay, toKey, tone);
    }
    if (p < 1) {
      requestAnimationFrame(tick);
    } else {
      trail.remove();
      halo.remove();
      bead.remove();
      if (!rippled) emitTargetRipple(fxSvg, lay, toKey, tone);
    }
  };
  requestAnimationFrame(tick);
}

/** Builds a chamfered octagonal polygon points string for sculptural Hub Command Cores. */
function octagonPoints(
  /** @type {number} */ x,
  /** @type {number} */ y,
  /** @type {number} */ w,
  /** @type {number} */ h,
  /** @type {number} */ cut = 12,
) {
  return [
    `${x + cut},${y}`,
    `${x + w - cut},${y}`,
    `${x + w},${y + cut}`,
    `${x + w},${y + h - cut}`,
    `${x + w - cut},${y + h}`,
    `${x + cut},${y + h}`,
    `${x},${y + h - cut}`,
    `${x},${y + cut}`,
  ].join(" ");
}

/** Builds a pointed signal-intake chevron polygon for Inbound Sources (looks like an input socket!). */
function intakeWedgePoints(
  /** @type {number} */ x,
  /** @type {number} */ y,
  /** @type {number} */ w,
  /** @type {number} */ h,
) {
  const tip = 10;
  return [
    `${x + 4},${y}`,
    `${x + w - tip},${y}`,
    `${x + w},${y + h / 2}`,
    `${x + w - tip},${y + h}`,
    `${x + 4},${y + h}`,
    `${x},${y + h - 4}`,
    `${x},${y + 4}`,
  ].join(" ");
}

/**
 * Renders the World-Space Fluxvita yellow-to-blue atmospheric aura + infinite dot-matrix & ASCII
 * drafting grid that pans and scales smoothly with the camera.
 * @param {HTMLCanvasElement} canvas
 */
export function initAmbientCanvas(canvas) {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return { redraw: () => {}, setCamera: () => {}, setMood: () => {} };
  const parent = canvas.parentElement;
  if (parent === null) return { redraw: () => {}, setCamera: () => {}, setMood: () => {} };

  let w = 0;
  let h = 0;
  let camTx = 0;
  let camTy = 0;
  let camScale = 1;
  let mood = "entry";
  let raf = 0;
  let baseDirty = true;
  let camSettleTimer = 0;
  const baseCanvas = document.createElement("canvas");
  const baseCtx = baseCanvas.getContext("2d");

  const rebuildBase = () => {
    baseDirty = false;
    if (baseCtx === null || w <= 0 || h <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const bw = Math.round(w * dpr);
    const bh = Math.round(h * dpr);
    if (baseCanvas.width !== bw || baseCanvas.height !== bh) {
      baseCanvas.width = bw;
      baseCanvas.height = bh;
    }
    baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    baseCtx.clearRect(0, 0, w, h);

    // Solar Chronometer Studio Light-Field: restrained solar-gold east + sky-cerulean west refraction
    const goldStrength = mood === "perm" ? 0.19 : mood === "cosmos" ? 0.13 : 0.15;
    const skyStrength = mood === "perm" ? 0.1 : mood === "cosmos" ? 0.17 : 0.14;
    const gx0 = (mood === "perm" ? w * 0.74 : w * 0.86) + camTx * 0.08;
    const gy0 = (mood === "perm" ? h * 0.18 : h * 0.12) + camTy * 0.08;
    const gGold = baseCtx.createRadialGradient(gx0, gy0, 0, gx0, gy0, Math.max(w, h) * 0.54);
    gGold.addColorStop(0, `rgba(229, 161, 25, ${goldStrength})`);
    gGold.addColorStop(0.48, `rgba(245, 184, 46, ${(goldStrength * 0.24).toFixed(3)})`);
    gGold.addColorStop(1, "rgba(245, 184, 46, 0)");
    baseCtx.fillStyle = gGold;
    baseCtx.fillRect(0, 0, w, h);

    const bx0 = (mood === "cosmos" ? w * 0.18 : w * 0.12) + camTx * 0.08;
    const by0 = (mood === "cosmos" ? h * 0.8 : h * 0.88) + camTy * 0.08;
    const gBlue = baseCtx.createRadialGradient(bx0, by0, 0, bx0, by0, Math.max(w, h) * 0.52);
    gBlue.addColorStop(0, `rgba(56, 189, 248, ${skyStrength})`);
    gBlue.addColorStop(0.5, `rgba(125, 211, 252, ${(skyStrength * 0.24).toFixed(3)})`);
    gBlue.addColorStop(1, "rgba(125, 211, 252, 0)");
    baseCtx.fillStyle = gBlue;
    baseCtx.fillRect(0, 0, w, h);

    const worldStep = camScale < 0.68 ? 52 : 28;
    const screenStep = Math.max(16, worldStep * camScale);
    const originX = w / 2 + camTx;
    const originY = h / 2 + camTy;
    const colStart = Math.floor(-originX / screenStep) - 1;
    const colEnd = Math.ceil((w - originX) / screenStep) + 1;
    const rowStart = Math.floor(-originY / screenStep) - 1;
    const rowEnd = Math.ceil((h - originY) / screenStep) + 1;

    baseCtx.font = '500 9px "SF Mono", ui-monospace, Menlo, monospace';
    baseCtx.textAlign = "center";
    baseCtx.textBaseline = "middle";
    baseCtx.fillStyle = "rgba(17, 19, 24, 0.08)";
    baseCtx.beginPath();
    for (let row = rowStart; row <= rowEnd; row++) {
      const gy = originY + row * screenStep;
      if (gy < -12 || gy > h + 12) continue;
      const rowMajor = ((row % 4) + 4) % 4 === 0;
      for (let col = colStart; col <= colEnd; col++) {
        const gx = originX + col * screenStep;
        if (gx < -12 || gx > w + 12) continue;
        if (rowMajor && ((col % 6) + 6) % 6 === 0) continue;
        baseCtx.moveTo(gx + 0.78, gy);
        baseCtx.arc(gx, gy, 0.78, 0, Math.PI * 2);
      }
    }
    baseCtx.fill();

    baseCtx.fillStyle = "rgba(17, 19, 24, 0.14)";
    for (let row = rowStart; row <= rowEnd; row++) {
      if (((row % 4) + 4) % 4 !== 0) continue;
      const gy = originY + row * screenStep;
      if (gy < -12 || gy > h + 12) continue;
      for (let col = colStart; col <= colEnd; col++) {
        if (((col % 6) + 6) % 6 !== 0) continue;
        const gx = originX + col * screenStep;
        if (gx < -12 || gx > w + 12) continue;
        baseCtx.fillText("+", gx, gy);
      }
    }
  };

  const draw = () => {
    raf = 0;
    if (w <= 0 || h <= 0) return;
    if (typeof document !== "undefined" && (document.hidden || parent.offsetParent === null))
      return;
    if (baseDirty) rebuildBase();

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(baseCanvas, 0, 0, w, h);
  };

  const schedule = () => {
    if (raf === 0 && typeof requestAnimationFrame === "function") {
      raf = requestAnimationFrame(draw);
    }
  };

  const resize = () => {
    const r = parent.getBoundingClientRect();
    const nw = Math.max(1, Math.round(r.width));
    const nh = Math.max(1, Math.round(r.height));
    if (nw === w && nh === h && !baseDirty) return;
    w = nw;
    h = nh;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    baseDirty = true;
    draw();
  };

  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(resize);
    ro.observe(parent);
  }
  resize();
  return {
    redraw: resize,
    /** @param {string} nextMood */
    setMood: (nextMood) => {
      if (mood === nextMood) return;
      mood = nextMood;
      baseDirty = true;
      schedule();
    },
    /** @param {number} tx @param {number} ty @param {number} scale */
    setCamera: (tx, ty, scale) => {
      if (
        Math.abs(tx - camTx) < 0.5 &&
        Math.abs(ty - camTy) < 0.5 &&
        Math.abs(scale - camScale) < 0.002
      ) {
        return;
      }
      camTx = tx;
      camTy = ty;
      camScale = scale;
      // Debounce offscreen dot-matrix re-rasterization until pan/zoom settles (0 canvas work mid-drag!)
      if (camSettleTimer !== 0) clearTimeout(camSettleTimer);
      camSettleTimer = window.setTimeout(() => {
        camSettleTimer = 0;
        baseDirty = true;
        schedule();
      }, 120);
    },
  };
}

/**
 * Infinite spatial camera controller supporting pan, zoom, Space-hold pan, Shift/Select marquee,
 * MiniMap teleport, and semantic zoom-out into Multi-Line Orbital Cosmos.
 *
 * @param {HTMLElement} viewportEl
 * @param {HTMLElement} worldEl
 * @param {HTMLElement} constViewEl
 * @param {HTMLElement} marqueeEl
 * @param {{
 *   isConstellation: () => boolean,
 *   getToolMode: () => "pan" | "select",
 *   onEnterConstellation: () => void,
 *   onExitConstellation: () => void,
 *   onCameraChange: (cam: { tx: number, ty: number, scale: number }) => void,
 *   onMarqueeSelect: (rect: { left: number, top: number, right: number, bottom: number }, additive: boolean) => void,
 *   onClearSelection: () => void,
 * }} opts
 */
export function initCanvasPanZoom(viewportEl, worldEl, constViewEl, marqueeEl, opts) {
  let tx = 0;
  let ty = 0;
  let scale = 1;
  let mode = /** @type {"none" | "pan" | "marquee"} */ ("none");
  let activePointerId = -1;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let marqueeAdditive = false;
  let spaceHeld = false;
  let pinchCooldownUntil = 0;
  let camAnimRaf = 0;

  const MIN_SCALE = 0.48;
  const MAX_SCALE = 2.2;
  const SEMANTIC_ZOOM_OUT = 0.62;

  const cancelCameraAnim = () => {
    if (camAnimRaf !== 0) {
      cancelAnimationFrame(camAnimRaf);
      camAnimRaf = 0;
    }
  };

  const clampPan = () => {
    tx = Math.max(-2400, Math.min(2400, tx));
    ty = Math.max(-1600, Math.min(1600, ty));
  };

  const apply = () => {
    clampPan();
    worldEl.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px) scale(${scale.toFixed(3)})`;
    opts.onCameraChange({ tx, ty, scale });
  };

  /**
   * Smoothly glides the camera to a target pose (used for buttons, fitToView, MiniMap, and Lens framing).
   * Cancelled instantaneously on any direct pointer/wheel input so manual manipulation stays 0ms crisp!
   * @param {number} targetTx @param {number} targetTy @param {number} targetScale @param {number} [ms]
   */
  const animateTo = (targetTx, targetTy, targetScale, ms = 270) => {
    cancelCameraAnim();
    const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, targetScale));
    if (prefersReducedMotion() || ms <= 0 || typeof requestAnimationFrame !== "function") {
      tx = targetTx;
      ty = targetTy;
      scale = clampedScale;
      apply();
      return;
    }
    const sx = tx;
    const sy = ty;
    const ss = scale;
    if (
      Math.abs(targetTx - sx) < 0.8 &&
      Math.abs(targetTy - sy) < 0.8 &&
      Math.abs(clampedScale - ss) < 0.004
    ) {
      tx = targetTx;
      ty = targetTy;
      scale = clampedScale;
      apply();
      return;
    }
    const t0 = performance.now();
    const step = (/** @type {number} */ now) => {
      const p = Math.min(1, (now - t0) / ms);
      const e = 1 - (1 - p) ** 4;
      tx = sx + (targetTx - sx) * e;
      ty = sy + (targetTy - sy) * e;
      scale = ss + (clampedScale - ss) * e;
      apply();
      if (p < 1) camAnimRaf = requestAnimationFrame(step);
      else camAnimRaf = 0;
    };
    camAnimRaf = requestAnimationFrame(step);
  };

  /** @param {number} nextScale @param {number} [clientX] @param {number} [clientY] */
  const zoomTo = (nextScale, clientX, clientY) => {
    cancelCameraAnim();
    const clamped = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
    const r = viewportEl.getBoundingClientRect();
    if (clientX !== undefined && clientY !== undefined && r.width > 0 && r.height > 0) {
      const px = clientX - r.left - r.width / 2;
      const py = clientY - r.top - r.height / 2;
      const wx = (px - tx) / scale;
      const wy = (py - ty) / scale;
      scale = clamped;
      tx = px - wx * scale;
      ty = py - wy * scale;
    } else {
      scale = clamped;
    }
    apply();
  };

  const hideActiveTooltips = () => {
    const t1 = document.getElementById("canvas-tooltip");
    if (t1 !== null) t1.hidden = true;
    const t2 = document.getElementById("cosmos-tooltip");
    if (t2 !== null) t2.hidden = true;
  };

  window.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    const targetEl = /** @type {HTMLElement | null} */ (e.target);
    const tag = targetEl?.tagName ?? "";
    if (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      tag === "BUTTON" ||
      targetEl?.isContentEditable
    ) {
      return;
    }
    if (
      document.querySelector("#proposal-sheet:not([hidden]), #cmd-palette:not([hidden])") !== null
    ) {
      return;
    }
    if (!viewportEl.hidden && !opts.isConstellation()) {
      e.preventDefault();
    }
    if (!spaceHeld) {
      spaceHeld = true;
      viewportEl.classList.remove("is-select-mode");
    }
  });
  const resetSpacePan = () => {
    if (!spaceHeld) return;
    spaceHeld = false;
    viewportEl.classList.toggle("is-select-mode", opts.getToolMode() === "select");
  };
  window.addEventListener("keyup", (e) => {
    if (e.code !== "Space") return;
    resetSpacePan();
  });
  window.addEventListener("blur", resetSpacePan);

  viewportEl.addEventListener("pointerdown", (e) => {
    if (opts.isConstellation()) return;
    if (e.button !== 0 && e.button !== 1) return;
    const target = /** @type {Element | null} */ (e.target);
    const skipCanvasDragSel = e.shiftKey
      ? ".t-node, .t-operator, .t-port, .t-pool, .t-vis-btn, .t-cond-pill, .t-airlock, .t-src, .t-sq-act, .t-sel-cta"
      : opts.getToolMode() === "select"
        ? ".t-node, .t-operator, .t-port, .t-pool, .t-vis-btn, .t-cond-pill, .t-airlock, .t-src, .t-squad:not(.is-ungrouped), .t-sq-act, .t-sel-cta"
        : ".t-node, .t-operator, .t-port, .t-encl-group, .t-pool, .t-vis-btn, .t-cond-pill, .t-airlock, .t-src, .t-squad, .t-sq-act, .t-sel-cta";
    if (e.button === 0 && target !== null && target.closest(skipCanvasDragSel) !== null) {
      return;
    }
    hideActiveTooltips();
    e.preventDefault();
    cancelCameraAnim();
    activePointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    lastX = e.clientX;
    lastY = e.clientY;

    const wantMarquee =
      e.button === 0 && !spaceHeld && (opts.getToolMode() === "select" || e.shiftKey);
    if (wantMarquee) {
      mode = "marquee";
      marqueeAdditive = e.shiftKey;
      marqueeEl.hidden = true;
    } else {
      mode = "pan";
      viewportEl.classList.add("is-panning");
      document.body.classList.add("is-panning");
    }
    if (typeof viewportEl.setPointerCapture === "function") {
      try {
        viewportEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failures on synthetic events.
      }
    }
  });

  viewportEl.addEventListener("pointermove", (e) => {
    if (mode === "none" || e.pointerId !== activePointerId) return;
    if (mode === "pan") {
      tx += e.clientX - lastX;
      ty += e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      apply();
    } else if (mode === "marquee") {
      const refEl =
        marqueeEl.offsetParent instanceof HTMLElement ? marqueeEl.offsetParent : viewportEl;
      const r = refEl.getBoundingClientRect();
      const x1 = Math.min(startX, e.clientX) - r.left;
      const y1 = Math.min(startY, e.clientY) - r.top;
      const mw = Math.abs(e.clientX - startX);
      const mh = Math.abs(e.clientY - startY);
      if (mw > 4 || mh > 4) {
        marqueeEl.hidden = false;
        marqueeEl.style.left = `${Math.round(x1)}px`;
        marqueeEl.style.top = `${Math.round(y1)}px`;
        marqueeEl.style.width = `${Math.round(mw)}px`;
        marqueeEl.style.height = `${Math.round(mh)}px`;
      }
    }
  });

  /** @param {PointerEvent} e */
  const endPointer = (e) => {
    if (mode === "none") return;
    const prevMode = mode;
    mode = "none";
    viewportEl.classList.remove("is-panning");
    document.body.classList.remove("is-panning");
    marqueeEl.hidden = true;
    if (activePointerId >= 0 && typeof viewportEl.releasePointerCapture === "function") {
      try {
        viewportEl.releasePointerCapture(activePointerId);
      } catch {
        // Ignore if already released.
      }
    }
    activePointerId = -1;

    const moved = Math.hypot(e.clientX - startX, e.clientY - startY);
    if (prevMode === "marquee" && moved > 6) {
      opts.onMarqueeSelect(
        {
          left: Math.min(startX, e.clientX),
          top: Math.min(startY, e.clientY),
          right: Math.max(startX, e.clientX),
          bottom: Math.max(startY, e.clientY),
        },
        marqueeAdditive,
      );
    } else if (moved <= 4 && !e.shiftKey) {
      opts.onClearSelection();
    }
  };
  viewportEl.addEventListener("pointerup", endPointer);
  viewportEl.addEventListener("pointercancel", endPointer);

  viewportEl.addEventListener(
    "wheel",
    (e) => {
      if (opts.isConstellation()) return;
      hideActiveTooltips();
      e.preventDefault();
      cancelCameraAnim();
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.max(0.8, Math.min(1.25, Math.exp(-e.deltaY * 0.0085)));
        const next = scale * factor;
        if (next < SEMANTIC_ZOOM_OUT && e.deltaY > 0 && Date.now() > pinchCooldownUntil) {
          pinchCooldownUntil = Date.now() + 450;
          tx = 0;
          ty = 0;
          scale = 1;
          apply();
          opts.onEnterConstellation();
          return;
        }
        zoomTo(next, e.clientX, e.clientY);
      } else {
        tx -= e.deltaX;
        ty -= e.deltaY;
        apply();
      }
    },
    { passive: false },
  );

  constViewEl.addEventListener(
    "wheel",
    (e) => {
      if (!opts.isConstellation()) return;
      if ((e.ctrlKey || e.metaKey) && e.deltaY < -4 && Date.now() > pinchCooldownUntil) {
        e.preventDefault();
        pinchCooldownUntil = Date.now() + 450;
        opts.onExitConstellation();
      }
    },
    { passive: false },
  );

  let gestureBase = 1;
  viewportEl.addEventListener("gesturestart", (e) => {
    e.preventDefault();
    gestureBase = scale;
  });
  viewportEl.addEventListener("gesturechange", (e) => {
    e.preventDefault();
    const gScale = /** @type {{ scale?: number }} */ (/** @type {unknown} */ (e)).scale ?? 1;
    const next = gestureBase * gScale;
    if (!opts.isConstellation() && next < SEMANTIC_ZOOM_OUT && Date.now() > pinchCooldownUntil) {
      pinchCooldownUntil = Date.now() + 450;
      tx = 0;
      ty = 0;
      scale = 1;
      apply();
      opts.onEnterConstellation();
      return;
    }
    zoomTo(next);
  });
  constViewEl.addEventListener("gesturechange", (e) => {
    if (!opts.isConstellation()) return;
    const gScale = /** @type {{ scale?: number }} */ (/** @type {unknown} */ (e)).scale ?? 1;
    if (gScale > 1.12 && Date.now() > pinchCooldownUntil) {
      e.preventDefault();
      pinchCooldownUntil = Date.now() + 450;
      opts.onExitConstellation();
    }
  });

  apply();

  return {
    getCamera: () => ({ tx, ty, scale }),
    getScale: () => scale,
    /** @param {number} factor @param {boolean} [animate] */
    zoomBy: (factor, animate = true) => {
      const next = scale * factor;
      if (!opts.isConstellation() && next < SEMANTIC_ZOOM_OUT && factor < 1) {
        cancelCameraAnim();
        tx = 0;
        ty = 0;
        scale = 1;
        apply();
        opts.onEnterConstellation();
        return;
      }
      if (animate) animateTo(tx, ty, next, 210);
      else zoomTo(next);
    },
    /** @param {boolean} [animate] */
    resetView: (animate = true) => {
      if (animate) animateTo(0, 0, 1, 260);
      else {
        cancelCameraAnim();
        tx = 0;
        ty = 0;
        scale = 1;
        apply();
      }
    },
    panToSvgPoint: (
      /** @type {number} */ svgX,
      /** @type {number} */ svgY,
      /** @type {number} */ svgW,
      /** @type {number} */ svgH,
      /** @type {boolean} */ animate = false,
    ) => {
      const nextTx = -(svgX - svgW / 2) * scale;
      const nextTy = -(svgY - svgH / 2) * scale;
      if (animate) animateTo(nextTx, nextTy, scale, 240);
      else {
        cancelCameraAnim();
        tx = nextTx;
        ty = nextTy;
        apply();
      }
    },
    /**
     * Fits the SVG canvas cleanly inside the unobstructed viewport area.
     * @param {{ leftPad?: number, rightPad?: number, topPad?: number, bottomPad?: number }} [pad]
     * @param {boolean} [animate]
     */
    fitToView: (pad = {}, animate = true) => {
      const svg = worldEl.querySelector("svg");
      const r = viewportEl.getBoundingClientRect();
      if (svg === null || r.width < 100 || r.height < 100) {
        if (animate) animateTo(0, 0, 1, 240);
        else {
          cancelCameraAnim();
          tx = 0;
          ty = 0;
          scale = 1;
          apply();
        }
        return;
      }
      const leftPad = pad.leftPad ?? 36;
      const rightPad = pad.rightPad ?? 36;
      const topPad = pad.topPad ?? 48;
      const bottomPad = pad.bottomPad ?? 68;
      const sw = Number(svg.getAttribute("width")) || 820;
      const sh = Number(svg.getAttribute("height")) || 380;
      const availW = Math.max(240, r.width - leftPad - rightPad);
      const availH = Math.max(180, r.height - topPad - bottomPad);
      const fit = Math.min(availW / sw, availH / sh);
      const nextScale = Math.max(0.58, Math.min(1.06, fit));
      const nextTx = Math.round((leftPad - rightPad) / 2);
      const nextTy = Math.round((topPad - bottomPad) / 2);
      if (animate) animateTo(nextTx, nextTy, nextScale, 280);
      else {
        cancelCameraAnim();
        scale = nextScale;
        tx = nextTx;
        ty = nextTy;
        apply();
      }
    },
  };
}

/**
 * Floating Multi-Decision Triage Deck (`#triage-dock`).
 * @param {{
 *   doc: Document,
 *   dockEl: HTMLElement,
 *   needsPill: HTMLButtonElement,
 *   objects: Map<string, Record<string, unknown>>,
 *   threads: Map<string, import("./threads.js").Thread>,
 *   localDevice: string,
 *   archivedAlerts: Set<string>,
 *   otherLineBlockers: { line: string, seat: string, kind: string, detail: string }[],
 *   inbox?: import("./threads.js").DecisionInbox,
 *   priorityOverrides?: Map<string, "P0" | "P1" | "P2">,
 *   triageOpen: boolean,
 *   suppressDock: boolean,
 *   activeIndex: number,
 *   now: number,
 *   onToggleOpen: () => void,
 *   onReply: (item: import("./threads.js").AttentionItem, text: string, btn?: HTMLButtonElement | null) => Promise<boolean>,
 *   onClear: (seat: string) => void,
 *   onOpenThread: (threadId: string) => void,
 *   onInspectSeat: (seat: string) => void,
 *   onRecoverSeat?: (seat: string, btn?: HTMLButtonElement | null) => void,
 *   onEnterSeat?: (seat: string, cmd: string, btn: HTMLButtonElement) => void,
 *   onCopyCmd: (cmd: string, btn: HTMLButtonElement) => void,
 *   onJumpOtherLine: (line: string, seat: string) => void,
 *   onOpenProposal?: (p: import("./threads.js").DecisionProposal) => void,
 *   onOpenJoin?: (j: import("./threads.js").DecisionJoin) => void,
 *   onOpenDecision?: (item: import("./threads.js").AttentionItem) => void,
 *   onQuickChooseDecision?: (item: import("./threads.js").AttentionItem, opt: import("./graph.js").SeatQuestionOption, btn?: HTMLButtonElement | null) => void,
 *   onDismissHandledInIde?: (item: import("./threads.js").AttentionItem, btn?: HTMLButtonElement | null) => void,
 *   onCyclePriority?: (key: string, current: "P0" | "P1" | "P2") => void,
 * }} ctx
 * @returns {{ count: number, totalAllLines: number }}
 */
export function renderTriageDock(ctx) {
  const { doc, dockEl, needsPill } = ctx;
  const raw = attentionItems(ctx.objects, ctx.threads, ctx.localDevice, ctx.priorityOverrides);
  const items = raw.filter((it) => !ctx.archivedAlerts.has(it.key));
  const other = ctx.otherLineBlockers;
  const proposals = ctx.inbox?.proposals ?? [];
  const joins = ctx.inbox?.joins ?? [];
  const govCount = proposals.length + joins.length;
  const totalAll = items.length + other.length + govCount;

  needsPill.hidden = totalAll === 0;
  if (totalAll > 0) {
    const extCount = other.length + govCount;
    needsPill.replaceChildren(
      iconEl(doc, "bell", { size: 13 }),
      te(
        doc,
        "span",
        extCount > 0 && items.length > 0 ? `${items.length}+${extCount}` : String(totalAll),
      ),
    );
    needsPill.title =
      govCount > 0
        ? `当前 Line ${items.length} 项待决，另有 ${govCount} 项治理/加入提案与 ${other.length} 项跨线待决（按 T 展开）`
        : other.length > 0
          ? `当前 Line ${items.length} 项待决，其他 Line 另有 ${other.length} 项（按 T 展开堆栈）`
          : `${items.length} 项待人工决策（按 T 展开堆栈）`;
  }

  if (totalAll === 0 || ctx.suppressDock) {
    dockEl.hidden = true;
    if (totalAll === 0) {
      dockEl.removeAttribute("data-sig");
      dockEl.replaceChildren();
    }
    return { count: items.length + govCount, totalAllLines: totalAll };
  }

  dockEl.hidden = false;
  const hasBad =
    items.some((it) => it.priority === "P0" || it.kind === "failed" || it.kind === "quota") ||
    proposals.some((p) => p.widens.length > 0);
  const sig = `${ctx.triageOpen ? "open" : "closed"}|${ctx.activeIndex}|${items.map((i) => `${i.key}:${i.priority}:${i.detail.slice(0, 24)}`).join(",")}|${other.map((o) => `${o.line}:${o.seat}`).join(",")}|gov:${proposals.map((p) => p.proposal_id).join(",")}:${joins.map((j) => j.index).join(",")}`;

  if (dockEl.getAttribute("data-sig") === sig) {
    return { count: items.length + govCount, totalAllLines: totalAll };
  }
  dockEl.setAttribute("data-sig", sig);

  const pill = doc.createElement("button");
  pill.type = "button";
  pill.className = `triage-pill${hasBad ? " has-bad" : ""}`;
  pill.title = ctx.triageOpen ? "收起待决策队列 (T)" : "展开全部待决策席位与治理提案 (T)";
  pill.addEventListener("click", ctx.onToggleOpen);

  const cnt = doc.createElement("span");
  cnt.className = "tr-cnt";
  cnt.append(iconEl(doc, "bell", { size: 11 }), te(doc, "span", String(totalAll)));

  const chips = doc.createElement("span");
  chips.className = "tr-chips";
  const p0Count =
    items.filter((i) => i.priority === "P0").length +
    proposals.filter((p) => p.widens.length > 0).length;
  if (p0Count > 0) {
    chips.append(te(doc, "span", `P0·${p0Count}`, { className: "prio-tag is-p0" }));
  }
  for (const it of items.slice(0, 2)) {
    const seatName = it.seat ?? it.title.split(" · ")[0] ?? it.badge;
    chips.append(te(doc, "span", `@${seatName}`, { className: "tr-mini" }));
  }
  if (items.length > 2) {
    chips.append(te(doc, "span", `+${items.length - 2}`, { className: "tr-mini" }));
  }
  if (govCount > 0) {
    const govChip = doc.createElement("span");
    govChip.className = "tr-mini";
    govChip.title = `${govCount} 项治理/加入待决`;
    govChip.append(iconEl(doc, "shield", { size: 10 }), te(doc, "span", String(govCount)));
    chips.append(govChip);
  }
  if (other.length > 0) {
    const oChip = doc.createElement("span");
    oChip.className = "tr-mini is-other-line";
    oChip.title = `其他 Line 另有 ${other.length} 项待决`;
    oChip.append(
      iconEl(doc, "external-arrow", { size: 10 }),
      te(doc, "span", String(other.length)),
    );
    chips.append(oChip);
  }
  pill.append(
    cnt,
    chips,
    iconEl(doc, ctx.triageOpen ? "chevron-up" : "chevron-down", { size: 12 }),
  );

  if (!ctx.triageOpen) {
    dockEl.replaceChildren(pill);
    return { count: items.length + govCount, totalAllLines: totalAll };
  }

  const stack = doc.createElement("div");
  stack.className = "triage-stack";

  const head = doc.createElement("div");
  head.className = "tr-stack-head";
  head.append(
    te(
      doc,
      "span",
      items.length > 0
        ? `当前 Line 待决策 (${items.length})`
        : `当前 Line 畅通 · 跨线待决 (${other.length})`,
    ),
  );
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn sm";
  closeBtn.title = "收起 (T)";
  closeBtn.append(iconEl(doc, "close", { size: 12 }));
  closeBtn.addEventListener("click", ctx.onToggleOpen);
  head.append(closeBtn);
  stack.append(head);

  const activeIdx =
    items.length > 0 ? ((ctx.activeIndex % items.length) + items.length) % items.length : 0;

  items.forEach((item, idx) => {
    const isBad = item.kind === "failed" || item.kind === "quota";
    const seatName = item.seat ?? item.title.split(" · ")[0] ?? "";
    const kindIcon =
      item.kind === "question" || item.kind === "person_msg"
        ? "question"
        : item.kind === "permission"
          ? "permission"
          : item.kind === "quota"
            ? "fuel"
            : "alert";

    const card = doc.createElement("div");
    card.className = `tr-card${idx === activeIdx ? " is-active" : ""}${isBad ? " is-bad" : ""}`;

    const top = doc.createElement("div");
    top.className = "tr-card-top";
    const pBtn = doc.createElement("button");
    pBtn.type = "button";
    pBtn.className = `prio-tag is-${item.priority.toLowerCase()}`;
    pBtn.textContent = item.priority;
    pBtn.title = "点击切换本会话优先级 (P0 → P1 → P2)";
    pBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      ctx.onCyclePriority?.(item.key, item.priority);
    });
    const seatObj = seatName ? ctx.objects.get(seatName) : undefined;
    const displaySeat = seatName ? (seatTitle(seatObj, seatName) ?? `@${seatName}`) : item.badge;
    const tag = doc.createElement("button");
    tag.type = "button";
    tag.className = `tr-seat-tag${isBad ? " is-bad" : ""}`;
    tag.title = seatName ? `查看「${displaySeat}」详情与上下文` : item.badge;
    tag.append(iconEl(doc, kindIcon, { size: 11 }), te(doc, "span", displaySeat));
    tag.addEventListener("click", () => {
      if (seatName && ctx.objects.has(seatName)) ctx.onInspectSeat(seatName);
      else if (item.threadId !== undefined) ctx.onOpenThread(item.threadId);
    });

    const msg = te(doc, "span", item.detail || item.title, { className: "tr-card-msg" });
    msg.title = visible(item.detail || item.title);
    top.append(pBtn, tag, msg);

    const thObj = item.threadId !== undefined ? ctx.threads.get(item.threadId) : undefined;
    const ideAct =
      item.kind === "question" || item.kind === "person_msg"
        ? matchIdeActivityForDecision(
            seatObj,
            item.question,
            thObj?.messages[0]?.ts ?? null,
            ctx.now,
          )
        : null;
    if (ideAct !== null) {
      const ideBadge = te(doc, "span", ideAct.label, {
        className: "sig-badge is-ok ide-engaged-tag",
      });
      ideBadge.title = ideAct.tooltip;
      top.append(ideBadge);
    }

    const att = /** @type {{ since?: unknown } | undefined} */ (seatObj?.["attention"]);
    const sinceTs =
      typeof att?.since === "string"
        ? att.since
        : item.threadId !== undefined
          ? (ctx.threads.get(item.threadId)?.updated ?? null)
          : null;
    if (sinceTs !== null) {
      top.append(te(doc, "span", agoText(sinceTs, ctx.now), { className: "tr-card-age" }));
    }
    card.append(top);

    const optCount = item.question?.optionItems.length ?? 0;
    if (optCount > 0 && item.question !== undefined && ctx.onOpenDecision !== undefined) {
      if (ctx.onQuickChooseDecision !== undefined) {
        const optList = doc.createElement("div");
        optList.className = "tr-opt-list";
        item.question.optionItems.slice(0, 3).forEach((opt, optIdx) => {
          const optBtn = doc.createElement("button");
          optBtn.type = "button";
          optBtn.className = `tr-opt-btn${opt.recommended ? " is-rec" : ""}`;
          optBtn.title = `点击立即执行方案 ${optIdx + 1}（4s 内可 ⌘Z 撤销）${opt.desc ? `\n${opt.desc}` : ""}`;
          const optBody = doc.createElement("div");
          optBody.className = "tr-opt-body";
          const optTop = doc.createElement("div");
          optTop.className = "tr-opt-top";
          if (opt.recommended) {
            optTop.append(iconEl(doc, "star-solid", { size: 9, className: "t-primary-star" }));
          }
          optTop.append(te(doc, "span", opt.label, { className: "tr-opt-lbl" }));
          optBody.append(optTop);
          if (opt.desc.trim() !== "") {
            optBody.append(te(doc, "span", opt.desc, { className: "tr-opt-desc" }));
          }
          optBtn.append(
            te(doc, "span", String(optIdx + 1), { className: "dec-opt-key" }),
            optBody,
            te(doc, "span", "", { className: "tr-opt-go" }),
          );
          const goEl = optBtn.lastElementChild;
          if (goEl !== null) goEl.append(iconEl(doc, "chevron-right", { size: 11 }));
          optBtn.addEventListener("click", () => ctx.onQuickChooseDecision?.(item, opt, optBtn));
          optList.append(optBtn);
        });
        card.append(optList);
      }
      const decRow = doc.createElement("div");
      decRow.className = "tr-cmd-row";
      const decBtn = doc.createElement("button");
      decBtn.type = "button";
      decBtn.className = ctx.onQuickChooseDecision !== undefined ? "btn-subtle sm" : "btn-gold sm";
      decBtn.title = `查看完整上下文、全部 ${optCount} 个方案或自定义回复`;
      decBtn.append(
        iconEl(doc, "layers", { size: 11 }),
        te(
          doc,
          "span",
          ctx.onQuickChooseDecision !== undefined
            ? optCount > 3
              ? `全部 ${optCount} 方案 / 上下文`
              : "完整上下文 / 自定义"
            : `${optCount} 方案决策`,
        ),
      );
      decBtn.addEventListener("click", () => ctx.onOpenDecision?.(item));
      decRow.append(decBtn);
      if (ctx.onDismissHandledInIde !== undefined) {
        const doneIdeBtn = doc.createElement("button");
        doneIdeBtn.type = "button";
        doneIdeBtn.className = "btn-subtle sm";
        doneIdeBtn.title = "已在 IDE 直接回复处理，关闭此待决卡（不重复派发）";
        doneIdeBtn.append(iconEl(doc, "check", { size: 11 }), te(doc, "span", "已在 IDE 处理"));
        doneIdeBtn.addEventListener("click", () => ctx.onDismissHandledInIde?.(item, doneIdeBtn));
        decRow.append(doneIdeBtn);
      }
      if (item.threadId !== undefined) {
        const thBtn = doc.createElement("button");
        thBtn.type = "button";
        thBtn.className = "ic-btn sm";
        thBtn.title = "查看完整线程";
        thBtn.append(iconEl(doc, "external-arrow", { size: 12 }));
        const tid = item.threadId;
        thBtn.addEventListener("click", () => ctx.onOpenThread(tid));
        decRow.append(thBtn);
      }
      card.append(decRow);
    } else if (item.question?.tool === "ask_question") {
      const row = doc.createElement("div");
      row.className = "tr-cmd-row";
      const acts = doc.createElement("div");
      acts.className = "dec-actions";
      const cmd = attachCommandFor(seatName, seatObj);

      const viewBtn = doc.createElement("button");
      viewBtn.type = "button";
      viewBtn.className = "btn-subtle sm";
      viewBtn.title = "展开查看完整提问与全部选项";
      viewBtn.append(iconEl(doc, "transcript", { size: 11 }), te(doc, "span", "查看全部提问"));
      viewBtn.addEventListener("click", () => {
        if (seatName) ctx.onInspectSeat(seatName);
      });
      acts.append(viewBtn);

      if (ctx.onEnterSeat !== undefined && seatName) {
        const ideBtn = doc.createElement("button");
        ideBtn.type = "button";
        ideBtn.className = "btn-gold sm";
        ideBtn.title = "切至 Antigravity IDE 完成点选（回答后此处自动消除）";
        ideBtn.append(iconEl(doc, "antigravity", { size: 11 }), te(doc, "span", "打开 IDE 回答"));
        ideBtn.addEventListener("click", () => ctx.onEnterSeat?.(seatName, cmd, ideBtn));
        acts.append(ideBtn);
      }

      const clearBtn = doc.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "btn-subtle sm";
      clearBtn.title = "忽略本次提问提醒";
      clearBtn.append(iconEl(doc, "check", { size: 11 }), te(doc, "span", "忽略"));
      clearBtn.addEventListener("click", () => {
        if (seatName) ctx.onClear(seatName);
      });
      acts.append(clearBtn);

      row.append(acts);
      card.append(row);
    } else if (item.kind === "question" || item.kind === "person_msg") {
      const form = doc.createElement("form");
      form.className = "tr-reply-row";
      const input = doc.createElement("input");
      input.type = "text";
      input.className = "tr-reply-input";
      input.placeholder = `直接回复 @${seatName}…`;
      input.autocomplete = "off";
      const sendBtn = doc.createElement("button");
      sendBtn.type = "submit";
      sendBtn.className = "btn-gold sm";
      sendBtn.append(iconEl(doc, "reply", { size: 11 }), te(doc, "span", "回复"));
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const val = input.value.trim();
        if (!val) {
          input.focus();
          return;
        }
        sendBtn.disabled = true;
        const ok = await ctx.onReply(item, val, sendBtn);
        sendBtn.disabled = false;
        if (ok) input.value = "";
      });
      form.append(input, sendBtn);
      if (ctx.onDismissHandledInIde !== undefined) {
        const doneIdeBtn = doc.createElement("button");
        doneIdeBtn.type = "button";
        doneIdeBtn.className = "ic-btn sm";
        doneIdeBtn.title = "已在 IDE 直接回复处理，一键消卡（不重复派发）";
        doneIdeBtn.setAttribute("aria-label", "已在 IDE 处理");
        doneIdeBtn.append(iconEl(doc, "check", { size: 12 }));
        doneIdeBtn.addEventListener("click", () => ctx.onDismissHandledInIde?.(item, doneIdeBtn));
        form.append(doneIdeBtn);
      }
      if (item.threadId !== undefined) {
        const thBtn = doc.createElement("button");
        thBtn.type = "button";
        thBtn.className = "ic-btn sm";
        thBtn.title = "查看完整线程";
        thBtn.append(iconEl(doc, "external-arrow", { size: 12 }));
        const tid = item.threadId;
        thBtn.addEventListener("click", () => ctx.onOpenThread(tid));
        form.append(thBtn);
      }
      card.append(form);
    } else {
      const row = doc.createElement("div");
      row.className = "tr-cmd-row";
      const caps = hostCapabilities(seatObj);
      const isAntigravity = caps.host === "antigravity";
      const cmd = attachCommandFor(seatName, seatObj);
      const acts = doc.createElement("div");
      acts.className = "dec-actions";

      if (isAntigravity) {
        const viewBtn = doc.createElement("button");
        viewBtn.type = "button";
        viewBtn.className = "btn-gold sm";
        viewBtn.append(iconEl(doc, "transcript", { size: 11 }), te(doc, "span", "查看详情"));
        viewBtn.addEventListener("click", () => {
          if (seatName) ctx.onInspectSeat(seatName);
        });
        acts.append(viewBtn);
        if (item.kind === "failed" && ctx.onRecoverSeat !== undefined) {
          const recBtn = doc.createElement("button");
          recBtn.type = "button";
          recBtn.className = "btn-subtle sm";
          recBtn.append(iconEl(doc, "refresh", { size: 11 }), te(doc, "span", "继续执行"));
          recBtn.addEventListener("click", () => {
            if (seatName) ctx.onRecoverSeat?.(seatName, recBtn);
          });
          acts.append(recBtn);
        }
        const clearBtn = doc.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "btn-subtle sm";
        clearBtn.append(iconEl(doc, "check", { size: 11 }), te(doc, "span", "忽略"));
        clearBtn.addEventListener("click", () => {
          if (seatName) ctx.onClear(seatName);
        });
        acts.append(clearBtn);
      } else {
        if (caps.canAttach) {
          const cmdPill = doc.createElement("span");
          cmdPill.className = "dec-cmd-pill";
          cmdPill.append(iconEl(doc, "terminal", { size: 11 }), te(doc, "code", cmd));
          row.append(cmdPill);

          if (ctx.onEnterSeat !== undefined) {
            const enterBtn = doc.createElement("button");
            enterBtn.type = "button";
            enterBtn.className = "btn-subtle sm";
            enterBtn.append(iconEl(doc, "terminal", { size: 11 }), te(doc, "span", "进入"));
            enterBtn.addEventListener("click", () => ctx.onEnterSeat?.(seatName, cmd, enterBtn));
            acts.append(enterBtn);
          } else {
            const copyBtn = doc.createElement("button");
            copyBtn.type = "button";
            copyBtn.className = "btn-subtle sm";
            copyBtn.append(iconEl(doc, "copy", { size: 11 }), te(doc, "span", "复制"));
            copyBtn.addEventListener("click", () => ctx.onCopyCmd(cmd, copyBtn));
            acts.append(copyBtn);
          }
        } else {
          const txNote = te(doc, "span", `${caps.host} 不支持外部 attach · 可直接查看会话记录`, {
            className: "hint mono",
          });
          row.append(txNote);
          const viewTx = doc.createElement("button");
          viewTx.type = "button";
          viewTx.className = "btn-subtle sm";
          viewTx.append(iconEl(doc, "transcript", { size: 11 }), te(doc, "span", "看会话"));
          viewTx.addEventListener("click", () => {
            if (seatName) ctx.onInspectSeat(seatName);
          });
          acts.append(viewTx);
        }

        const clearBtn = doc.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "btn-gold sm";
        clearBtn.append(
          iconEl(doc, "check", { size: 11 }),
          te(doc, "span", item.kind === "permission" ? "已批准" : "清除"),
        );
        clearBtn.addEventListener("click", () => {
          if (seatName) ctx.onClear(seatName);
        });
        acts.append(clearBtn);
      }
      row.append(acts);
      card.append(row);
    }
    stack.append(card);
  });

  // 0034 / #383 Decision Inbox: LAN Hub Governance Proposals & Device Join Requests
  if (govCount > 0) {
    const gSec = doc.createElement("div");
    gSec.className = "tr-gov-sec";
    gSec.append(
      te(doc, "div", `治理提案与新设备加入 (${govCount})`, { className: "tr-stack-head" }),
    );
    for (const p of proposals) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "tr-gov-card";
      const main = doc.createElement("div");
      main.className = "tr-gov-main";
      const top = doc.createElement("div");
      top.className = "tr-gov-top";
      top.append(
        iconEl(doc, "key", { size: 11 }),
        te(doc, "span", p.kind),
        ...(p.widens.length > 0
          ? [te(doc, "span", `放宽 ${p.widens.length} 项`, { className: "risk-tag" })]
          : []),
      );
      main.append(
        top,
        te(doc, "span", p.title, { className: "tr-gov-title" }),
        te(
          doc,
          "span",
          p.may_confirm
            ? `可由本机口令确认 · #${p.proposal_id.slice(0, 8)}`
            : `等待其他确认人 · #${p.proposal_id.slice(0, 8)}`,
          { className: "tr-gov-sub" },
        ),
      );
      btn.append(
        main,
        te(doc, "span", p.may_confirm ? "核对确认" : "查看", { className: "btn-gold sm" }),
      );
      btn.addEventListener("click", () => ctx.onOpenProposal?.(p));
      gSec.append(btn);
    }
    for (const j of joins) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "tr-gov-card is-join";
      const main = doc.createElement("div");
      main.className = "tr-gov-main";
      const top = doc.createElement("div");
      top.className = "tr-gov-top";
      top.append(
        iconEl(doc, "shield", { size: 11 }),
        te(doc, "span", j.rejoin ? "设备重连申请" : "新设备加入申请"),
      );
      main.append(
        top,
        te(doc, "span", `${j.device_name}${j.address ? ` · ${j.address}` : ""}`, {
          className: "tr-gov-title",
        }),
        te(
          doc,
          "span",
          j.verification_code ? `核对码 ${j.verification_code}` : `请求 #${j.index}`,
          { className: "tr-gov-sub" },
        ),
      );
      btn.append(main, te(doc, "span", "认领核对", { className: "btn-subtle sm" }));
      btn.addEventListener("click", () => ctx.onOpenJoin?.(j));
      gSec.append(btn);
    }
    stack.append(gSec);
  }

  if (other.length > 0) {
    const sec = doc.createElement("div");
    sec.className = "tr-other-sec";
    sec.append(
      te(doc, "div", `其他 Line 待处理 (${other.length})`, { className: "tr-stack-head" }),
    );
    for (const o of other.slice(0, 5)) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "tr-other-row";
      const left = doc.createElement("span");
      left.className = "tr-card-top";
      left.append(
        te(doc, "span", o.line, { className: "tl-line-pill" }),
        te(doc, "span", `@${o.seat} · ${clip(o.detail, 26)}`, { className: "tr-card-msg" }),
      );
      btn.append(left, iconEl(doc, "external-arrow", { size: 12 }));
      btn.addEventListener("click", () => ctx.onJumpOtherLine(o.line, o.seat));
      sec.append(btn);
    }
    stack.append(sec);
  }

  dockEl.replaceChildren(pill, stack);
  return { count: items.length + govCount, totalAllLines: totalAll };
}

/**
 * Floating Permission Governance & Live Dry-Run Policy Inspector (`#perm-inspector`),
 * visible when Canvas Lens === `"perm"`.
 *
 * @param {{
 *   doc: Document,
 *   el: HTMLElement,
 *   visible: boolean,
 *   rules: Record<string, unknown> | null,
 *   objects: Map<string, Record<string, unknown>>,
 *   me: string,
 *   actor: string,
 *   dryTarget: string,
 *   dryTier: "passive" | "turn" | "now",
 *   onChangeTarget: (seat: string) => void,
 *   onChangeTier: (tier: "passive" | "turn" | "now") => void,
 *   onExitPermLens: () => void,
 * }} ctx
 * @returns {{ target: string, verdict: "allow" | "warn" | "deny" | null }}
 */
export function renderPermissionInspector(ctx) {
  const { doc, el } = ctx;
  if (!ctx.visible) {
    if (!el.hidden) {
      el.classList.remove("is-open");
      const prevTimer = Number(el.dataset["hideTimer"] ?? "0");
      if (prevTimer !== 0) clearTimeout(prevTimer);
      el.dataset["hideTimer"] = String(
        setTimeout(
          () => {
            if (!el.classList.contains("is-open")) {
              el.hidden = true;
              el.replaceChildren();
            }
          },
          prefersReducedMotion() ? 0 : 190,
        ),
      );
    }
    return { target: "", verdict: null };
  }
  const prevTimer = Number(el.dataset["hideTimer"] ?? "0");
  if (prevTimer !== 0) {
    clearTimeout(prevTimer);
    delete el.dataset["hideTimer"];
  }
  const wasHidden = el.hidden;
  el.hidden = false;
  if (wasHidden) {
    el.classList.remove("is-open");
    requestAnimationFrame(() => el.classList.add("is-open"));
  } else {
    el.classList.add("is-open");
  }
  const mat = evaluatePermissions(ctx.rules, ctx.objects, ctx.me, ctx.actor);
  const allSeats = [...ctx.objects.values()]
    .filter((o) => "instance" in o)
    .map((o) => String(o["seat"]))
    .filter((s) => s !== ctx.actor)
    .sort((a, b) => a.localeCompare(b));
  const target = allSeats.includes(ctx.dryTarget) ? ctx.dryTarget : (allSeats[0] ?? "");

  const head = doc.createElement("div");
  head.className = "pi-head";
  const actorEl = doc.createElement("span");
  actorEl.className = "pi-actor";
  actorEl.append(
    iconEl(doc, "shield", { size: 14 }),
    te(doc, "span", mat.isPerson ? `你 (${ctx.me})` : `@${ctx.actor}`),
  );
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn-subtle sm";
  closeBtn.textContent = "返回流转";
  closeBtn.addEventListener("click", ctx.onExitPermLens);
  head.append(actorEl, closeBtn);

  const stats = doc.createElement("div");
  stats.className = "pi-stats";
  stats.append(
    te(doc, "span", `可达 ${mat.allowCount}`, { className: "pi-pill is-allow" }),
    ...(mat.manageCount > 0
      ? [te(doc, "span", `控权 ${mat.manageCount}`, { className: "pi-pill is-manage" })]
      : []),
    ...(mat.denyCount > 0
      ? [te(doc, "span", `显式拦截 ${mat.denyCount}`, { className: "pi-pill is-deny" })]
      : []),
    ...(mat.isolatedCount > 0
      ? [te(doc, "span", `零信任隔离 ${mat.isolatedCount}`, { className: "pi-pill is-iso" })]
      : []),
  );

  const dry = doc.createElement("div");
  dry.className = "pi-dry";
  dry.append(te(doc, "span", "Dry-Run 规则试探", { className: "pi-sub" }));

  const row = doc.createElement("div");
  row.className = "pi-dry-row";
  const sel = doc.createElement("select");
  sel.className = "pi-dry-sel";
  sel.id = "pi-target-sel";
  sel.setAttribute("aria-label", "试探目标席位");
  for (const s of allSeats) {
    const opt = doc.createElement("option");
    opt.value = s;
    opt.textContent = visible(`→ @${s}`);
    sel.append(opt);
  }
  sel.value = target;
  sel.addEventListener("change", () => ctx.onChangeTarget(sel.value));

  const tiers = doc.createElement("div");
  tiers.className = "pi-tier-group";
  for (const tier of /** @type {const} */ (["passive", "turn", "now"])) {
    const b = doc.createElement("button");
    b.type = "button";
    b.className = `pi-tier-btn${ctx.dryTier === tier ? " is-on" : ""}`;
    b.dataset["dryTier"] = tier;
    b.textContent = tier;
    b.addEventListener("click", () => ctx.onChangeTier(tier));
    tiers.append(b);
  }
  row.append(sel, tiers);
  dry.append(row);

  /** @type {"allow" | "warn" | "deny" | null} */
  let dryVerdict = null;
  if (target !== "") {
    const v = dryRunDispatch(ctx.rules, ctx.objects, ctx.me, ctx.actor, target, ctx.dryTier);
    dryVerdict = v.verdict;
    const box = doc.createElement("div");
    box.className = `pi-verdict is-${v.verdict}`;
    box.id = "pi-verdict";
    box.append(te(doc, "b", v.headline), te(doc, "span", v.detail));
    dry.append(box);
  }

  el.replaceChildren(head, stats, dry);
  return { target, verdict: dryVerdict };
}

/**
 * Renders the live interactive MiniMap radar in `#canvas-minimap`.
 * @param {Document} doc
 * @param {HTMLElement} minimapEl
 * @param {import("./graph.js").TerritoryLayout} lay
 * @param {HTMLElement} viewportEl
 * @param {{ tx: number, ty: number, scale: number }} cam
 * @param {(svgX: number, svgY: number, svgW: number, svgH: number) => void} onPanToSvg
 */
/**
 * Cached MiniMap state per host element so camera pan/zoom only mutates the single viewport `<rect>`
 * without rebuilding SVG nodes or forcing layout (`getBoundingClientRect`) on every wheel frame.
 * @type {WeakMap<HTMLElement, {
 *   lay: import("./graph.js").TerritoryLayout,
 *   svg: SVGElement,
 *   vpRect: SVGElement,
 *   vpW: number,
 *   vpH: number,
 *   onPanToSvg: (sx: number, sy: number, sw: number, sh: number) => void,
 * }>}
 */
const MINIMAP_CACHE = new WeakMap();
/** @type {WeakMap<HTMLElement, { w: number, h: number }>} */
const VIEWPORT_SIZE_CACHE = new WeakMap();

/** @param {HTMLElement} viewportEl */
function readCachedViewportSize(viewportEl) {
  let cached = VIEWPORT_SIZE_CACHE.get(viewportEl);
  if (cached === undefined) {
    const r = viewportEl.getBoundingClientRect();
    cached = { w: r.width, h: r.height };
    VIEWPORT_SIZE_CACHE.set(viewportEl, cached);
    if (typeof ResizeObserver === "function") {
      const target = cached;
      const ro = new ResizeObserver((entries) => {
        const cr = entries[0]?.contentRect;
        if (cr !== undefined && cr.width > 0 && cr.height > 0) {
          target.w = cr.width;
          target.h = cr.height;
        }
      });
      ro.observe(viewportEl);
    }
  } else if (cached.w <= 0 || cached.h <= 0) {
    const r = viewportEl.getBoundingClientRect();
    cached.w = r.width;
    cached.h = r.height;
  }
  return cached;
}

/**
 * Updates `#canvas-minimap` cleanly; only rebuilds the static node SVG when `lay` changes, and
 * updates the single `.mm-vp` viewport rect in O(1) with zero forced layouts during pan/zoom!
 * @param {Document} doc
 * @param {HTMLElement} minimapEl
 * @param {import("./graph.js").TerritoryLayout} lay
 * @param {HTMLElement} viewportEl
 * @param {{ tx: number, ty: number, scale: number }} cam
 * @param {(sx: number, sy: number, sw: number, sh: number) => void} onPanToSvg
 */
export function renderCanvasMiniMap(doc, minimapEl, lay, viewportEl, cam, onPanToSvg) {
  if (minimapEl.hidden) return;
  const vpSize = readCachedViewportSize(viewportEl);
  const existing = MINIMAP_CACHE.get(minimapEl);
  if (existing !== undefined && existing.lay === lay && existing.svg.parentNode === minimapEl) {
    existing.onPanToSvg = onPanToSvg;
    if (vpSize.w > 0 && vpSize.h > 0) {
      const visW = vpSize.w / cam.scale;
      const visH = vpSize.h / cam.scale;
      const cx = lay.width / 2 - cam.tx / cam.scale;
      const cy = lay.height / 2 - cam.ty / cam.scale;
      existing.vpRect.setAttribute("x", (cx - visW / 2).toFixed(1));
      existing.vpRect.setAttribute("y", (cy - visH / 2).toFixed(1));
      existing.vpRect.setAttribute("width", visW.toFixed(1));
      existing.vpRect.setAttribute("height", visH.toFixed(1));
      existing.vpRect.removeAttribute("display");
    } else {
      existing.vpRect.setAttribute("display", "none");
    }
    return;
  }

  let minX = 0;
  let minY = 0;
  let maxX = lay.width;
  let maxY = lay.height;
  for (const e of lay.enclosures) {
    minX = Math.min(minX, e.x);
    minY = Math.min(minY, e.y);
    maxX = Math.max(maxX, e.x + e.w);
    maxY = Math.max(maxY, e.y + e.h);
  }
  for (const n of lay.nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  for (const s of lay.sources) {
    minX = Math.min(minX, s.x);
    minY = Math.min(minY, s.y);
    maxX = Math.max(maxX, s.x + s.w);
    maxY = Math.max(maxY, s.y + s.h);
  }
  const pad = 64;
  const vbX = minX - pad;
  const vbY = minY - pad;
  const vbW = Math.max(300, maxX - minX + pad * 2);
  const vbH = Math.max(200, maxY - minY + pad * 2);

  const svg = svgEl(doc, "svg", {
    viewBox: `${vbX} ${vbY} ${vbW} ${vbH}`,
    preserveAspectRatio: "xMidYMid meet",
  });

  for (const e of lay.enclosures) {
    svg.append(
      svgEl(doc, "rect", {
        x: e.x,
        y: e.y,
        width: e.w,
        height: e.h,
        rx: 12,
        fill: "rgba(96, 126, 162, 0.12)",
        stroke: "rgba(96, 126, 162, 0.34)",
        "stroke-width": 4,
      }),
    );
  }
  // Operator medallion dot on MiniMap
  svg.append(
    svgEl(doc, "circle", {
      cx: lay.operator.cx,
      cy: lay.operator.cy,
      r: 20,
      fill: "#f59e0b",
    }),
  );
  for (const s of lay.sources) {
    svg.append(
      svgEl(doc, "rect", { x: s.x, y: s.y, width: s.w, height: s.h, rx: 8, fill: "#cbd5e1" }),
    );
  }
  for (const p of lay.pools) {
    svg.append(
      svgEl(doc, "circle", {
        cx: p.x + p.w / 2,
        cy: p.y + p.h / 2,
        r: 26,
        fill: "#60a5fa",
      }),
    );
  }
  for (const n of lay.nodes) {
    const st = stateClass(n.obj["state"]);
    const fill = n.isHub
      ? "#0ea5e9"
      : n.elevated
        ? "rgba(229, 161, 25, 0.35)"
        : st === "working"
          ? "#38bdf8"
          : st === "blocked"
            ? "#f5b82e"
            : st === "failed"
              ? "#ef4444"
              : st === "idle"
                ? "#10b981"
                : "#cbd5e1";
    svg.append(svgEl(doc, "rect", { x: n.x, y: n.y, width: n.w, height: n.h, rx: 14, fill }));
  }

  const vpRect = svgEl(doc, "rect", {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    rx: 10,
    class: "mm-vp",
  });
  if (vpSize.w > 0 && vpSize.h > 0) {
    const visW = vpSize.w / cam.scale;
    const visH = vpSize.h / cam.scale;
    const cx = lay.width / 2 - cam.tx / cam.scale;
    const cy = lay.height / 2 - cam.ty / cam.scale;
    vpRect.setAttribute("x", (cx - visW / 2).toFixed(1));
    vpRect.setAttribute("y", (cy - visH / 2).toFixed(1));
    vpRect.setAttribute("width", visW.toFixed(1));
    vpRect.setAttribute("height", visH.toFixed(1));
  } else {
    vpRect.setAttribute("display", "none");
  }
  svg.append(vpRect);

  const entry = {
    lay,
    svg,
    vpRect,
    vpW: vpSize.w,
    vpH: vpSize.h,
    onPanToSvg,
  };
  MINIMAP_CACHE.set(minimapEl, entry);

  const moveToEvent = (/** @type {PointerEvent} */ ev) => {
    const mr = minimapEl.getBoundingClientRect();
    if (mr.width <= 0 || mr.height <= 0) return;
    const s = Math.min(mr.width / vbW, mr.height / vbH);
    const drawW = vbW * s;
    const drawH = vbH * s;
    const offX = mr.left + (mr.width - drawW) / 2;
    const offY = mr.top + (mr.height - drawH) / 2;
    const wx = vbX + (ev.clientX - offX) / s;
    const wy = vbY + (ev.clientY - offY) / s;
    entry.onPanToSvg(wx, wy, lay.width, lay.height);
  };

  svg.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    moveToEvent(e);
    const onMove = (/** @type {PointerEvent} */ mv) => moveToEvent(mv);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  });

  minimapEl.replaceChildren(svg);
}

/**
 * Layer 2: Renders the redesigned non-flowchart Spatial Territory Canvas + Permission Lens X-Ray!
 *
 * @param {{
 *   doc: Document,
 *   graphHost: HTMLElement,
 *   viewportEl: HTMLElement,
/** @type {WeakMap<HTMLElement, { sig: string, lay: import("./graph.js").TerritoryLayout }>} */
const TERRITORY_RENDER_CACHE = new WeakMap();

/**
 * Renders the 4D Territory Spatial Canvas.
 * @param {{
 *   doc: Document,
 *   graphHost: HTMLElement,
 *   viewportEl: HTMLElement,
 *   minimapEl: HTMLElement,
 *   tooltipEl: HTMLElement,
 *   metaEl: HTMLElement,
 *   accountRailEl: HTMLElement,
 *   lineBadgesEl: HTMLElement,
 *   swimlaneEl?: HTMLElement | null,
 *   stageEl?: HTMLElement | null,
 *   clearFocusBtn: HTMLButtonElement,
 *   resetPosBtn: HTMLButtonElement,
 *   objects: Map<string, Record<string, unknown>>,
 *   line?: string | null,
 *   rules: Record<string, unknown> | null,
 *   messages: Map<string, import("./threads.js").Envelope>,
 *   threads: Map<string, import("./threads.js").Thread>,
 *   seenPairs: Set<string>,
 *   localDevice: string,
 *   me: string,
 *   demo: boolean,
 *   lens: "flow" | "perm",
 *   permActor: string,
 *   permAnimateDraw?: boolean,
 *   permDryTarget?: string,
 *   permDryVerdict?: "allow" | "warn" | "deny" | null,
 *   showRules: boolean,
 *   activeOnly: boolean,
 *   selectedSeat: string | null,
 *   selectedNodes: Set<string>,
 *   highlightedThread: string | null,
 *   highlightAccount: string | null,
 *   expandedPools: Set<string>,
 *   collabVisibility: Map<string, "blackbox" | "transparent">,
 *   nodeOffsets: Map<string, { dx: number, dy: number }>,
 *   primarySeats?: Set<string>,
 *   wildcardDevices?: Set<string>,
 *   ackedCompletions?: ReadonlySet<string>,
 *   squads?: { id: string, name: string, color?: string, collapsed?: boolean }[],
 *   collapsedSquads?: ReadonlySet<string>,
 *   seatSquadOverrides?: ReadonlyMap<string, string | null>,
 *   squadContexts?: ReadonlyMap<string, import("./threads.js").SquadContext>,
 *   ephemeralSeats?: ReadonlySet<string>,
 *   renderRev?: string,
 *   getCamera: () => { tx: number, ty: number, scale: number },
 *   onPanToSvg: (svgX: number, svgY: number, svgW: number, svgH: number) => void,
 *   onInteractionChange: (active: boolean) => void,
 *   onOffsetsChanged: (lay?: import("./graph.js").TerritoryLayout) => void,
 *   onSelectSeat: (seat: string) => void,
 *   onCustomizeAvatar?: (seat: string, triggerEl: Element) => void,
 *   onClickOperator: () => void,
 *   onAddAgent?: (opts: { device?: string | null, remote?: boolean }) => void,
 *   onToggleSquadCollapse?: (squadId: string) => void,
 *   onCreateSquad?: () => void,
 *   onEditSquad?: (squadId: string) => void,
 *   onInlineRenameSquad?: (squadId: string, anchorEl: SVGElement) => void,
 *   onDeleteSquad?: (squadId: string) => void,
 *   onLaunchSquadRescue?: (squadId: string, triggerEl?: Element | null) => void,
 *   onGroupSelected?: (triggerEl: Element) => void,
 *   onAssignSeatSquad?: (seat: string, squadId: string | null) => void,
 *   onImportSeats?: () => void,
 *   onSelectPermActor: (actor: string, dryTarget?: string) => void,
 *   onInspectAirlock: (gate: { fromUser: string, toUser: string, maxDeliver: string, seats: string[] }) => void,
 *   onToggleNodeSelect: (key: string) => void,
 *   onPortConnect: (fromSeat: string, toSeat: string) => void,
 *   onPortClick?: (seat: string, triggerEl?: Element | null) => void,
 *   onTogglePool: (poolKey: string) => void,
 *   onCollapseAllPools?: () => void,
 *   onToggleCollabVis: (user: string) => void,
 *   onHoverAccount: (acctId: string | null) => void,
 *   onClickAccount: (acctId: string) => void,
 *   onReleaseCond: (condId: string, triggerEl?: Element | null) => void,
 * }} ctx
 * @returns {import("./graph.js").TerritoryLayout}
 */
export function renderTerritoryCanvas(ctx) {
  const {
    doc,
    graphHost,
    viewportEl,
    minimapEl,
    tooltipEl,
    metaEl,
    accountRailEl,
    lineBadgesEl,
    swimlaneEl = null,
    stageEl = null,
  } = ctx;
  const isPerm = ctx.lens === "perm";
  /** @type {((seatName: string | null) => void) | null} */
  let activeSetHover = null;

  /**
   * Renders or hides the Docked Left Vertical "Needs You" Swimlane beside the spatial canvas.
   * @param {import("./graph.js").TerritoryLayout} lay
   */
  const syncAttentionSwimlane = (lay) => {
    if (swimlaneEl === null) return;
    const lane = !isPerm ? lay.attentionLane : null;
    if (lane === null || lane.items.length === 0) {
      swimlaneEl.hidden = true;
      swimlaneEl.replaceChildren();
      stageEl?.classList.remove("has-attn-lane");
      return;
    }
    const hasBad = lane.items.some((x) => x.reason === "failed" || x.reason === "critical");
    const head = doc.createElement("div");
    head.className = "attn-head";
    const dot = doc.createElement("span");
    dot.className = hasBad ? "attn-dot is-bad" : "attn-dot";
    head.append(
      dot,
      te(doc, "span", "需要你", { className: "attn-title" }),
      te(doc, "span", String(lane.count), { className: "attn-cnt" }),
      te(doc, "span", "处理后回原位", { className: "attn-hint" }),
    );

    const rail = doc.createElement("div");
    rail.className = "attn-rail";
    for (const item of lane.items) {
      const card = doc.createElement("button");
      card.type = "button";
      card.className = `attn-card is-${item.reason}${ctx.selectedSeat === item.seat ? " is-hi" : ""}`;
      card.setAttribute("data-seat", item.seat);

      const topRow = doc.createElement("div");
      topRow.className = "attn-card-top";
      const seatObj = ctx.objects.get(item.seat);
      const starRule = /** @type {{ hub?: unknown } | undefined} */ (ctx.rules?.["star"]);
      const isHubSeat = typeof starRule?.hub === "string" && starRule.hub === item.seat;
      const attState =
        item.reason === "failed"
          ? "failed"
          : item.reason === "blocked" || item.reason === "ask"
            ? "blocked"
            : stateClass(seatObj?.["state"]);
      const avCfg = getSeatAvatar(item.seat, {
        line: ctx.line ?? null,
        title: item.title,
        isHub: isHubSeat,
      });
      const avEl = createAvatarMedallion(doc, avCfg, {
        size: 24,
        state: attState,
        interactive: ctx.onCustomizeAvatar !== undefined,
        title: `${item.title} · 点击换肤/头饰/眼镜`,
      });
      if (ctx.onCustomizeAvatar !== undefined) {
        avEl.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ctx.onCustomizeAvatar?.(item.seat, avEl);
        });
      }
      const tagText =
        item.reason === "failed"
          ? "失败"
          : item.reason === "blocked"
            ? (item.priority ?? "P1")
            : item.reason === "ask"
              ? "待回复"
              : item.pct !== null
                ? `${item.pct}%`
                : "高载";
      topRow.append(
        avEl,
        te(doc, "span", item.title, { className: "attn-card-name" }),
        te(doc, "span", tagText, { className: "attn-tag" }),
      );
      card.append(topRow, te(doc, "div", clip(item.subtitle, 76), { className: "attn-card-sub" }));

      if (item.pct !== null && (item.healthTier === "critical" || item.healthTier === "warn")) {
        const bar = doc.createElement("span");
        bar.className = "attn-card-bar";
        const fill = doc.createElement("i");
        fill.style.width = `${Math.min(100, Math.max(8, item.pct))}%`;
        bar.append(fill);
        card.append(bar);
      }

      card.addEventListener("mouseenter", () => activeSetHover?.(item.seat));
      card.addEventListener("mouseleave", () => activeSetHover?.(null));
      card.addEventListener("click", (ev) => {
        ev.stopPropagation();
        ctx.onSelectSeat(item.seat);
      });
      rail.append(card);
    }

    swimlaneEl.replaceChildren(head, rail);
    swimlaneEl.hidden = false;
    stageEl?.classList.add("has-attn-lane");
  };

  const vpW = Math.max(820, Math.round(viewportEl.clientWidth - 24));
  if (typeof ctx.renderRev === "string" && ctx.renderRev !== "") {
    const sig = [
      ctx.renderRev,
      getAvatarRevision(),
      vpW,
      ctx.lens,
      ctx.permActor,
      ctx.permDryTarget ?? "",
      ctx.permDryVerdict ?? "",
      ctx.showRules ? 1 : 0,
      ctx.activeOnly ? 1 : 0,
      ctx.selectedSeat ?? "",
      [...ctx.selectedNodes].sort().join(","),
      ctx.highlightedThread ?? "",
      ctx.highlightAccount ?? "",
      [...ctx.expandedPools].sort().join(","),
      [...ctx.collabVisibility.entries()]
        .map(([k, v]) => `${k}:${v}`)
        .sort()
        .join(","),
      [...ctx.nodeOffsets.entries()]
        .map(([k, v]) => `${k}:${Math.round(v.dx)},${Math.round(v.dy)}`)
        .sort()
        .join(","),
      ctx.primarySeats ? [...ctx.primarySeats].sort().join(",") : "",
      ctx.wildcardDevices ? [...ctx.wildcardDevices].sort().join(",") : "",
      ctx.ackedCompletions ? [...ctx.ackedCompletions].sort().join(",") : "",
      ctx.squads
        ? ctx.squads
            .map((s) => `${s.id}:${s.name}:${s.color ?? ""}:${s.collapsed ? 1 : 0}`)
            .join(",")
        : "",
      ctx.collapsedSquads ? [...ctx.collapsedSquads].sort().join(",") : "",
      ctx.seatSquadOverrides
        ? [...ctx.seatSquadOverrides.entries()]
            .map(([k, v]) => `${k}:${v ?? ""}`)
            .sort()
            .join(",")
        : "",
    ].join("|");
    const hit = TERRITORY_RENDER_CACHE.get(graphHost);
    if (hit !== undefined && hit.sig === sig && graphHost.firstChild !== null) {
      syncAttentionSwimlane(hit.lay);
      return hit.lay;
    }
    graphHost.dataset["pendingSig"] = sig;
  }
  tooltipEl.hidden = true;
  if (viewportEl.dataset["tipWired"] !== "1") {
    viewportEl.dataset["tipWired"] = "1";
    viewportEl.addEventListener("mouseleave", () => {
      tooltipEl.hidden = true;
    });
  }
  const allObjs = [...ctx.objects.values()];
  const seats = allObjs.filter((o) => "instance" in o);
  const gates = openGates(ctx.rules, allObjs, ctx.me);
  const conds = conditionalTasks(ctx.messages.values(), ctx.threads);
  const flowEdges = activeFlowEdges(
    ctx.messages.values(),
    ctx.threads,
    ctx.highlightedThread,
    ctx.objects,
    ctx.me,
    ctx.localDevice,
  );
  const acctPools = accountQuotaPools(allObjs, ctx.me);
  const permMatrix = isPerm
    ? evaluatePermissions(ctx.rules, ctx.objects, ctx.me, ctx.permActor)
    : null;

  /** @type {Set<string> | null} */
  let hiSeats = null;
  if (!isPerm && ctx.highlightedThread !== null && ctx.threads.has(ctx.highlightedThread)) {
    const rId = rootOf(ctx.threads, ctx.highlightedThread);
    const tree = [ctx.threads.get(rId), ...descendants(ctx.threads, rId).map((d) => d.thread)];
    hiSeats = new Set();
    for (const th of tree) {
      if (th === undefined) continue;
      for (const p of th.participants) hiSeats.add(p);
    }
    for (const c of conds) {
      if (c.rootId === rId || c.id === rId) {
        hiSeats.add(c.targetSeat);
        hiSeats.add(c.fromSeat);
      }
    }
  } else if (!isPerm && ctx.highlightAccount !== null) {
    const pool = acctPools.find((p) => p.id === ctx.highlightAccount);
    if (pool !== undefined) hiSeats = new Set(pool.seats);
  }

  ctx.clearFocusBtn.hidden =
    ctx.highlightedThread === null && ctx.highlightAccount === null && !ctx.activeOnly;
  ctx.resetPosBtn.hidden = ctx.nodeOffsets.size === 0;

  const computeLayout = () =>
    territoryLayout({
      objects: allObjs,
      rules: ctx.rules,
      localDevice: ctx.localDevice,
      me: ctx.me,
      width: vpW,
      seenPairs: ctx.seenPairs,
      expandedPools: ctx.expandedPools,
      collabVisibility: ctx.collabVisibility,
      openGatesList: gates,
      flowEdges,
      nodeOffsets: ctx.nodeOffsets,
      ...(ctx.squads !== undefined ? { squads: ctx.squads } : {}),
      ...(ctx.collapsedSquads !== undefined ? { collapsedSquads: ctx.collapsedSquads } : {}),
      ...(ctx.seatSquadOverrides !== undefined
        ? { seatSquadOverrides: ctx.seatSquadOverrides }
        : {}),
      ...(ctx.ackedCompletions !== undefined ? { ackedCompletions: ctx.ackedCompletions } : {}),
    });

  /** @param {MouseEvent} e @param {string} title @param {string} sub */
  const showTip = (e, title, sub) => {
    const r = viewportEl.getBoundingClientRect();
    tooltipEl.replaceChildren(
      te(doc, "div", title, { className: "tt-head" }),
      te(doc, "div", sub, { className: "tt-sub" }),
    );
    tooltipEl.hidden = false;
    const tw = tooltipEl.offsetWidth || 200;
    const th = tooltipEl.offsetHeight || 48;
    const x = Math.min(Math.max(8, e.clientX - r.left + 12), Math.max(8, r.width - tw - 12));
    const y = Math.min(Math.max(8, e.clientY - r.top + 12), Math.max(8, r.height - th - 12));
    tooltipEl.style.left = `${x}px`;
    tooltipEl.style.top = `${y}px`;
  };
  const hideTip = () => {
    tooltipEl.hidden = true;
  };

  /**
   * Builds and mounts the live Territory SVG + MiniMap at 60fps.
   * @param {{ x1: number, y1: number, x2: number, y2: number }[]} [snapGuides]
   * @param {string | null} [focusSeat]
   * @returns {import("./graph.js").TerritoryLayout}
   */
  const mountLiveSvg = (snapGuides = [], focusSeat = null) => {
    const lay = computeLayout();
    const svg = svgEl(doc, "svg", {
      viewBox: `0 0 ${lay.width} ${lay.height}`,
      width: lay.width,
      height: lay.height,
      class: ctx.showRules && !isPerm ? "t-svg" : "t-svg t-rules-hidden",
      role: "img",
      "aria-label": isPerm ? "batolin 权限与隔离透镜画布" : "batolin 无限空间领地画布",
    });

    const getSvgScale = () => {
      const r = svg.getBoundingClientRect();
      return {
        left: r.left,
        top: r.top,
        scaleX: r.width > 0 ? lay.width / r.width : 1,
        scaleY: r.height > 0 ? lay.height / r.height : 1,
      };
    };

    /**
     * Universal 60fps drag engine for Operator, Hub, EVERY Seat, EVERY Enclosure, Source, & Pool.
     * @param {Element} el
     * @param {{
     *   offsetKey: string,
     *   multiSelectable: boolean,
     *   dragInSelectMode?: boolean,
     *   excludeSnapSeats?: ReadonlySet<string>,
     *   leadBox: { x: number, y: number, w: number, h: number },
     *   seatName?: string,
     *   onClick: (ev: PointerEvent) => void,
     * }} cfg
     */
    const bindDraggable = (el, cfg) => {
      el.addEventListener("pointerdown", (rawEv) => {
        const e = /** @type {PointerEvent} */ (rawEv);
        if (e.button !== 0) return;
        const target = /** @type {Element | null} */ (e.target);
        if (
          target !== null &&
          target.closest(".t-port, .t-vis-btn, .t-cond-pill, .t-encl-add, .t-sq-act") !== null
        ) {
          return;
        }
        if (
          !cfg.multiSelectable &&
          ((!cfg.dragInSelectMode && viewportEl.classList.contains("is-select-mode")) || e.shiftKey)
        ) {
          return;
        }
        e.stopPropagation();
        e.preventDefault();

        const startX = e.clientX;
        const startY = e.clientY;
        const { left: svgLeft, top: svgTop, scaleX, scaleY } = getSvgScale();
        const keys =
          cfg.multiSelectable && ctx.selectedNodes.has(cfg.offsetKey) && ctx.selectedNodes.size > 1
            ? [...ctx.selectedNodes]
            : [cfg.offsetKey];
        const starts = keys.map((k) => {
          const prev = ctx.nodeOffsets.get(k);
          return { key: k, dx: prev?.dx ?? 0, dy: prev?.dy ?? 0 };
        });
        const snapTargets =
          keys.length === 1
            ? lay.nodes
                .filter(
                  (other) => other.name !== cfg.offsetKey && !cfg.excludeSnapSeats?.has(other.name),
                )
                .map((other) => ({ cx: other.x + other.w / 2, cy: other.y + other.h / 2 }))
            : [];
        const canDropSquad =
          cfg.seatName !== undefined &&
          keys.length === 1 &&
          lay.squads.some((sq) => !sq.ungrouped) &&
          typeof ctx.onAssignSeatSquad === "function";
        const origSq =
          canDropSquad && cfg.seatName !== undefined
            ? (lay.squads.find(
                (sq) => !sq.ungrouped && sq.seatNames.includes(cfg.seatName ?? ""),
              ) ?? null)
            : null;
        const currentSqId = origSq?.id ?? null;
        const origSqBounds =
          origSq !== null ? { x: origSq.x, y: origSq.y, w: origSq.w, h: origSq.h } : null;
        /** @type {string | null} */
        let dropSquadId = null;
        let detachFromSquad = false;
        const syncDropHighlight = (/** @type {string | null} */ nextSqId) => {
          if (dropSquadId === nextSqId) return;
          dropSquadId = nextSqId;
          for (const sqEl of graphHost.querySelectorAll(".t-squad.is-drop-target")) {
            sqEl.classList.remove("is-drop-target");
          }
          if (nextSqId !== null) {
            graphHost
              .querySelector(`.t-squad[data-squad-id="${CSS.escape(nextSqId)}"]`)
              ?.classList.add("is-drop-target");
          }
        };

        let dragged = false;
        let rafId = 0;
        /** @type {{ x1: number, y1: number, x2: number, y2: number }[]} */
        let pendingGuides = [];

        /** @param {PointerEvent} mv */
        const onMove = (mv) => {
          if (!dragged && Math.hypot(mv.clientX - startX, mv.clientY - startY) < 4) return;
          if (!dragged) {
            dragged = true;
            hideTip();
            viewportEl.classList.add("is-dragging-node");
            el.classList.add("is-grabbed");
            ctx.onInteractionChange(true);
          }
          let ddx = (mv.clientX - startX) * scaleX;
          let ddy = (mv.clientY - startY) * scaleY;
          /** @type {{ x1: number, y1: number, x2: number, y2: number }[]} */
          const guides = [];

          if (!mv.altKey && snapTargets.length > 0) {
            const curCx = cfg.leadBox.x + cfg.leadBox.w / 2 + ddx;
            const curCy = cfg.leadBox.y + cfg.leadBox.h / 2 + ddy;
            let bestDx = 7;
            let snapX = null;
            let bestDy = 7;
            let snapY = null;
            for (const t of snapTargets) {
              if (Math.abs(curCx - t.cx) < bestDx) {
                bestDx = Math.abs(curCx - t.cx);
                snapX = t.cx;
              }
              if (Math.abs(curCy - t.cy) < bestDy) {
                bestDy = Math.abs(curCy - t.cy);
                snapY = t.cy;
              }
            }
            if (snapX !== null) {
              ddx += snapX - curCx;
              guides.push({ x1: snapX, y1: -80, x2: snapX, y2: lay.height + 80 });
            }
            if (snapY !== null) {
              ddy += snapY - curCy;
              guides.push({ x1: -80, y1: snapY, x2: lay.width + 80, y2: snapY });
            }
          }

          for (const st of starts) {
            ctx.nodeOffsets.set(st.key, {
              dx: Math.round(st.dx + ddx),
              dy: Math.round(st.dy + ddy),
            });
          }
          pendingGuides = guides;
          ctx.resetPosBtn.hidden = false;

          if (canDropSquad) {
            const ptX = (mv.clientX - svgLeft) * scaleX;
            const ptY = (mv.clientY - svgTop) * scaleY;
            const hitSq = lay.squads.find(
              (sq) =>
                !sq.ungrouped &&
                sq.id !== currentSqId &&
                ptX >= sq.x &&
                ptX <= sq.x + sq.w &&
                ptY >= sq.y &&
                ptY <= sq.y + sq.h,
            );
            syncDropHighlight(hitSq?.id ?? null);
            const DETACH_MARGIN = 30;
            detachFromSquad =
              hitSq === undefined &&
              origSqBounds !== null &&
              (ptX < origSqBounds.x - DETACH_MARGIN ||
                ptX > origSqBounds.x + origSqBounds.w + DETACH_MARGIN ||
                ptY < origSqBounds.y - DETACH_MARGIN ||
                ptY > origSqBounds.y + origSqBounds.h + DETACH_MARGIN);
            if (detachFromSquad) {
              showTip(mv, "松手移出当前分组", "卡片将留在拖放位置");
            } else {
              hideTip();
            }
          }

          if (rafId === 0) {
            rafId = requestAnimationFrame(() => {
              rafId = 0;
              const dragFocus =
                cfg.seatName ??
                (lay.nodes.some((nd) => nd.name === cfg.offsetKey) ? cfg.offsetKey : null);
              mountLiveSvg(pendingGuides, dragFocus);
              if (dropSquadId !== null) {
                graphHost
                  .querySelector(`.t-squad[data-squad-id="${CSS.escape(dropSquadId)}"]`)
                  ?.classList.add("is-drop-target");
              }
            });
          }
        };

        /** @param {PointerEvent} upEv */
        const onUp = (upEv) => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          if (rafId !== 0) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          viewportEl.classList.remove("is-dragging-node");
          el.classList.remove("is-grabbed");
          const landedSquad = dropSquadId;
          const shouldDetach = detachFromSquad;
          detachFromSquad = false;
          syncDropHighlight(null);
          hideTip();
          if (dragged) {
            ctx.onInteractionChange(false);
            if (canDropSquad && landedSquad !== null && cfg.seatName !== undefined) {
              ctx.nodeOffsets.delete(cfg.offsetKey);
              ctx.onAssignSeatSquad?.(
                cfg.seatName,
                landedSquad === "__ungrouped__" ? null : landedSquad,
              );
              return;
            }
            const finalLay = mountLiveSvg([]);
            ctx.onOffsetsChanged(finalLay);
            if (canDropSquad && shouldDetach && cfg.seatName !== undefined) {
              ctx.onAssignSeatSquad?.(cfg.seatName, null);
            }
          } else {
            cfg.onClick(upEv);
          }
        };

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      });
    };

    const defs = svgEl(doc, "defs", {});
    const hubGrad = svgEl(doc, "linearGradient", {
      id: "bat-hub-grad",
      x1: "0%",
      y1: "0%",
      x2: "100%",
      y2: "100%",
    });
    hubGrad.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": "#f5b82e" }),
      svgEl(doc, "stop", { offset: "48%", "stop-color": "#38bdf8" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": "#0ea5e9" }),
    );
    defs.append(hubGrad);

    const flowGrad = svgEl(doc, "linearGradient", {
      id: "bat-flow-grad",
      gradientUnits: "userSpaceOnUse",
      x1: "0",
      y1: "0",
      x2: String(Math.max(600, lay.width)),
      y2: String(Math.max(400, lay.height)),
    });
    flowGrad.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": "#f5b82e" }),
      svgEl(doc, "stop", { offset: "50%", "stop-color": "#38bdf8" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": "#0ea5e9" }),
    );
    defs.append(flowGrad);

    // White-base luminous state washes & flowing sheen gradients (zero harsh colored card outlines!)
    /** @type {readonly [string, readonly (readonly [string, string, string])[], boolean][]} */
    const stateGrads = [
      [
        "bat-wash-working",
        [
          ["0%", "#ffffff", "0"],
          ["28%", "#dbeffe", "0.66"],
          ["50%", "#eff8ff", "0.45"],
          ["72%", "#dbeffe", "0.66"],
          ["100%", "#ffffff", "0"],
        ],
        false,
      ],
      [
        "bat-wash-ask",
        [
          ["0%", "#ffffff", "0"],
          ["26%", "#fde68a", "0.48"],
          ["50%", "#fef3c7", "0.78"],
          ["74%", "#fde68a", "0.48"],
          ["100%", "#ffffff", "0"],
        ],
        false,
      ],
      [
        "bat-wash-ask-rest",
        [
          ["0%", "#ffffff", "1"],
          ["100%", "#fffbeb", "1"],
        ],
        true,
      ],
      [
        "bat-wash-done",
        [
          ["0%", "#ffffff", "0"],
          ["30%", "#bbf7d0", "0.42"],
          ["52%", "#dcfce7", "0.58"],
          ["74%", "#bbf7d0", "0.38"],
          ["100%", "#ffffff", "0"],
        ],
        false,
      ],
      [
        "bat-wash-done-rest",
        [
          ["0%", "#ffffff", "1"],
          ["100%", "#f3fdf7", "1"],
        ],
        true,
      ],
      [
        "bat-wash-fail",
        [
          ["0%", "#ffffff", "0"],
          ["30%", "#fecaca", "0.48"],
          ["50%", "#fee2e2", "0.68"],
          ["70%", "#fecaca", "0.48"],
          ["100%", "#ffffff", "0"],
        ],
        false,
      ],
      [
        "bat-wash-fail-rest",
        [
          ["0%", "#ffffff", "1"],
          ["100%", "#fff5f5", "1"],
        ],
        true,
      ],
      [
        "bat-wash-ephemeral",
        [
          ["0%", "#ffffff", "1"],
          ["100%", "#fff5ee", "1"],
        ],
        true,
      ],
    ];
    for (const [gid, stops, diagonal] of stateGrads) {
      const lg = svgEl(doc, "linearGradient", {
        id: gid,
        x1: "0%",
        y1: "0%",
        x2: "100%",
        y2: diagonal ? "100%" : "0%",
      });
      for (const [off, col, op] of stops) {
        lg.append(svgEl(doc, "stop", { offset: off, "stop-color": col, "stop-opacity": op }));
      }
      defs.append(lg);
    }

    const hatch = svgEl(doc, "pattern", {
      id: "bat-hatch",
      width: 8,
      height: 8,
      patternUnits: "userSpaceOnUse",
      patternTransform: "rotate(45)",
    });
    hatch.append(
      svgEl(doc, "line", {
        x1: 0,
        y1: 0,
        x2: 0,
        y2: 8,
        stroke: "rgba(148,163,184,0.18)",
        "stroke-width": 2,
      }),
    );
    defs.append(hatch);

    /** @param {string} id @param {string} fill */
    const mkArrow = (id, fill) => {
      const m = svgEl(doc, "marker", {
        id,
        viewBox: "0 0 8 8",
        refX: 6.5,
        refY: 4,
        markerWidth: 5.5,
        markerHeight: 5.5,
        orient: "auto-start-reverse",
      });
      m.append(svgEl(doc, "path", { d: "M 1 1.5 L 6.8 4 L 1 6.5 Z", fill }));
      defs.append(m);
    };
    mkArrow("arr-blue", "#0ea5e9");
    mkArrow("arr-gold", "#f5b82e");
    mkArrow("arr-indigo", "#0284c7");
    mkArrow("arr-ok", "#10b981");
    mkArrow("arr-bad", "#ef4444");
    svg.append(defs);

    // 1. Cross-User Territories
    for (const z of lay.zones) {
      const g = svgEl(doc, "g", { class: "t-zone" });
      g.append(
        svgEl(doc, "rect", {
          x: z.x,
          y: z.y,
          width: z.w,
          height: z.h,
          rx: 12,
          class: z.isForeign
            ? `t-zone-foreign${z.visibility === "transparent" ? " is-transparent" : ""}`
            : "t-zone-own",
        }),
      );
      appendSvgIcon(doc, g, z.isForeign ? "lock" : "person", z.x + 12, z.y + 10, 12, "t-encl-ic");
      const lbl = svgEl(doc, "text", { x: z.x + 29, y: z.y + 20, class: "t-zone-label" });
      lbl.textContent = visible(z.isForeign ? `@${z.user}` : `${z.user} · 本域`);
      g.append(lbl);

      if (z.isForeign) {
        const isTrans = z.visibility === "transparent";
        const btnW = isTrans ? 82 : 84;
        const bx = z.x + z.w - btnW - 10;
        const by = z.y + 7;
        const btn = svgEl(doc, "g", {
          class: `t-vis-btn${isTrans ? " is-on" : ""}`,
          "data-vis-user": z.user,
        });
        btn.append(svgEl(doc, "rect", { x: bx, y: by, width: btnW, height: 21, rx: 5 }));
        appendSvgIcon(doc, btn, isTrans ? "eye" : "eye-off", bx + 6, by + 4.5, 12);
        const bt = svgEl(doc, "text", { x: bx + 22, y: by + 14 });
        bt.textContent = isTrans ? "团队透明" : "§6.2 黑盒";
        btn.append(bt);
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onToggleCollabVis(z.user);
        });
        btn.addEventListener("mousemove", (e) =>
          showTip(
            e,
            isTrans ? `团队透明档 · @${z.user}` : `§6.2 黑盒隔离 · @${z.user}`,
            isTrans
              ? `已模拟对方显式授权可见：展开设备分组与活跃步数（凭据/账号仍私有）。点击切回默认黑盒。`
              : `默认零信任隐私膜：隐藏对方设备名与私有账号，仅见 open 放开席位状态。点击模拟团队透明档。`,
          ),
        );
        btn.addEventListener("mouseleave", hideTip);
        g.append(btn);
      }
      svg.append(g);
    }

    // 2. Curved Translucent Cross-User Security Membrane (replaces flat flowchart divider!)
    if (lay.divider !== null) {
      const { x: dx, y1, y2 } = lay.divider;
      const my = (y1 + y2) / 2;
      const curveD = `M ${dx} ${y1} C ${dx - 16} ${(y1 + my) / 2} ${dx + 16} ${(my + y2) / 2} ${dx} ${y2}`;
      const dg = svgEl(doc, "g", { class: "t-trust-axis" });
      dg.append(svgEl(doc, "path", { d: curveD, class: "t-membrane-band" }));
      dg.append(svgEl(doc, "path", { d: curveD, class: "t-membrane-line" }));
      const dl = svgEl(doc, "text", {
        x: dx,
        y: y1 - 8,
        "text-anchor": "middle",
        class: "t-divider-lbl",
      });
      dl.textContent = "§6.2 ZERO-TRUST MEMBRANE";
      dg.append(dl);
      svg.append(dg);
    }

    // 3. Hardware Enclosures (Draggable translucent hardware bays)
    for (const enc of lay.enclosures) {
      const eg = svgEl(doc, "g", { class: "t-encl-group", "data-encl": enc.name });
      const cls = `t-encl${enc.local ? " is-local" : ""}${enc.asleep ? " is-asleep" : ""}`;
      eg.append(
        svgEl(doc, "rect", { x: enc.x, y: enc.y, width: enc.w, height: enc.h, rx: 10, class: cls }),
      );
      if (enc.asleep) {
        eg.append(
          svgEl(doc, "rect", {
            x: enc.x,
            y: enc.y,
            width: enc.w,
            height: enc.h,
            rx: 10,
            fill: "url(#bat-hatch)",
          }),
        );
      }
      eg.append(
        svgEl(doc, "rect", {
          x: enc.x + 10,
          y: enc.y,
          width: enc.w - 20,
          height: 2.5,
          rx: 1.5,
          class: `t-encl-bar${enc.local ? " is-local" : ""}${enc.asleep ? " is-asleep" : ""}`,
        }),
      );
      const corners = [
        [enc.x, enc.y],
        [enc.x + enc.w, enc.y],
        [enc.x, enc.y + enc.h],
        [enc.x + enc.w, enc.y + enc.h],
      ];
      for (const [cx, cy] of corners) {
        eg.append(
          svgEl(doc, "line", { x1: cx - 3, y1: cy, x2: cx + 3, y2: cy, class: "t-encl-tick" }),
        );
        eg.append(
          svgEl(doc, "line", { x1: cx, y1: cy - 3, x2: cx, y2: cy + 3, class: "t-encl-tick" }),
        );
      }
      appendSvgIcon(doc, eg, deviceIconName(enc.name), enc.x + 11, enc.y + 10, 12, "t-encl-ic");
      const dn = svgEl(doc, "text", { x: enc.x + 27, y: enc.y + 20, class: "t-encl-name" });
      dn.textContent = visible(clip(enc.name, 18));
      eg.append(dn);

      const canSpawnHere =
        typeof ctx.onAddAgent === "function" &&
        !enc.asleep &&
        (enc.local || ctx.wildcardDevices?.has(enc.name) === true);

      const tag = svgEl(doc, "text", {
        x: enc.x + enc.w - (canSpawnHere ? 32 : 11),
        y: enc.y + 20,
        "text-anchor": "end",
        class: `t-encl-tag${enc.local ? "" : " remote"}`,
      });
      tag.textContent = enc.asleep ? "SLEEP" : enc.local ? "LOCAL" : "RELAY";
      eg.append(tag);

      if (canSpawnHere) {
        const addG = svgEl(doc, "g", {
          class: "t-encl-add",
          role: "button",
          tabindex: "0",
          "aria-label": `在 ${enc.name} 上新建 Agent`,
        });
        const ax = enc.x + enc.w - 18;
        const ay = enc.y + 16;
        addG.append(
          svgEl(doc, "circle", { cx: ax, cy: ay, r: 8 }),
          svgEl(doc, "path", { d: `M${ax - 3.2} ${ay}h6.4M${ax} ${ay - 3.2}v6.4` }),
        );
        addG.addEventListener("pointerdown", (ev) => ev.stopPropagation());
        addG.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ctx.onAddAgent?.({ device: enc.name, remote: !enc.local });
        });
        addG.addEventListener("mouseenter", (ev) =>
          showTip(ev, `在 ${enc.name} 新建 Agent`, "按 0031 通配前缀派生新席位"),
        );
        addG.addEventListener("mouseleave", hideTip);
        eg.append(addG);
      }

      bindDraggable(eg, {
        offsetKey: enc.key,
        multiSelectable: false,
        leadBox: enc,
        onClick: () => {},
      });
      svg.append(eg);
    }

    // 3b. L2 Squad / Folder Containers (Frosted glass sub-team clusters + collapsible summary folders!)
    const squadDotColor = (/** @type {string} */ c) =>
      c === "gold"
        ? "#f5b82e"
        : c === "emerald"
          ? "#10b981"
          : c === "violet"
            ? "#8b5cf6"
            : c === "coral"
              ? "#f97316"
              : c === "slate"
                ? "#94a3b8"
                : "#0ea5e9";
    const orderedSquads = lay.squads.filter((sq) => !sq.ungrouped);
    for (const sq of orderedSquads) {
      const hasAlert = sq.blockedCount > 0 || sq.failedCount > 0;
      const sg = svgEl(doc, "g", {
        class: [
          "t-squad",
          `is-color-${sq.color}`,
          sq.collapsed ? "is-collapsed" : "",
          sq.ungrouped ? "is-ungrouped" : "",
          hasAlert ? "has-alert" : "",
        ]
          .filter(Boolean)
          .join(" "),
        "data-squad-id": sq.id,
        "data-drag-key": sq.key,
      });

      if (sq.collapsed) {
        sg.append(
          svgEl(doc, "rect", {
            x: sq.x + 8,
            y: sq.y - 5,
            width: sq.w - 16,
            height: 12,
            rx: 6,
            class: "t-sq-stack-back",
          }),
        );
      }

      sg.append(
        svgEl(doc, "rect", {
          x: sq.x,
          y: sq.y,
          width: sq.w,
          height: sq.h,
          rx: 14,
          class: "t-sq-box",
        }),
      );
      sg.append(
        svgEl(doc, "rect", {
          x: sq.x + 14,
          y: sq.y,
          width: Math.max(24, sq.w - 28),
          height: 2.5,
          rx: 1.5,
          fill: squadDotColor(sq.color),
          class: "t-sq-bar",
        }),
      );

      const chevX = sq.x + 11;
      const chevY = sq.y + 12;
      const togG = svgEl(doc, "g", { class: "t-sq-act t-sq-toggle" });
      togG.append(
        svgEl(doc, "rect", {
          x: chevX - 3,
          y: chevY - 3,
          width: 18,
          height: 18,
          rx: 5,
          fill: "transparent",
        }),
      );
      appendSvgIcon(
        doc,
        togG,
        sq.collapsed ? "chevron-right" : "chevron-down",
        chevX,
        chevY,
        12,
        "t-sq-ic",
      );
      togG.addEventListener("click", (ev) => {
        ev.stopPropagation();
        hideTip();
        ctx.onToggleSquadCollapse?.(sq.id);
      });
      sg.append(togG);

      sg.append(
        svgEl(doc, "circle", {
          cx: sq.x + 31,
          cy: sq.y + 18,
          r: 3.8,
          fill: squadDotColor(sq.color),
        }),
      );
      const nameEl = svgEl(doc, "text", {
        x: sq.x + 40,
        y: sq.y + 22,
        class: `t-sq-name${sq.ungrouped ? "" : " is-editable"}`,
      });
      nameEl.textContent = visible(clip(sq.name, sq.collapsed ? 14 : 20));
      if (!sq.ungrouped) {
        nameEl.addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          hideTip();
          ctx.onInlineRenameSquad?.(sq.id, nameEl);
        });
        nameEl.addEventListener("mouseenter", (ev) =>
          showTip(ev, sq.name, "双击直接改名 · 点击右侧铅笔配置成员与共享上下文"),
        );
        nameEl.addEventListener("mouseleave", hideTip);
      }
      sg.append(nameEl);

      const metaBits = [`${sq.seatNames.length}席`];
      if (sq.workingCount > 0) metaBits.push(`${sq.workingCount}忙`);
      if (sq.blockedCount + sq.failedCount > 0) {
        metaBits.push(`${sq.blockedCount + sq.failedCount}待决`);
      }
      const sqCtx = !sq.ungrouped ? (ctx.squadContexts?.get(sq.id) ?? null) : null;
      if (sqCtx !== null) {
        const ptrCnt = sqCtx.pointers.length + (sqCtx.brief ? 1 : 0);
        metaBits.push(`MOC ${ptrCnt}`);
      }
      const hasRescueBtn = !sq.ungrouped && typeof ctx.onLaunchSquadRescue === "function";
      const rightPad = sq.ungrouped ? 12 : hasRescueBtn ? 116 : 52;
      const metaElTxt = svgEl(doc, "text", {
        x: sq.x + sq.w - rightPad,
        y: sq.y + 22,
        "text-anchor": "end",
        class: `t-sq-meta${hasAlert ? " is-alert" : ""}`,
      });
      metaElTxt.textContent = metaBits.join(" · ");
      sg.append(metaElTxt);

      if (!sq.ungrouped) {
        if (hasRescueBtn) {
          const rescueG = svgEl(doc, "g", { class: "t-sq-act t-sq-rescue" });
          const rx = sq.x + sq.w - 110;
          const ry = sq.y + 9;
          rescueG.append(
            svgEl(doc, "rect", {
              x: rx,
              y: ry,
              width: 62,
              height: 18,
              rx: 9,
              class: "t-sq-rescue-bg",
            }),
          );
          appendSvgRescueFlame(doc, rescueG, rx + 4, ry + 1.5, 14.5, "t-sq-rescue-ic");
          const rLbl = svgEl(doc, "text", {
            x: rx + 21,
            y: ry + 12.6,
            class: "t-sq-rescue-lbl",
          });
          rLbl.textContent = "临时协同";
          rescueG.append(rLbl);
          rescueG.addEventListener("click", (ev) => {
            ev.stopPropagation();
            hideTip();
            ctx.onLaunchSquadRescue?.(sq.id, rescueG);
          });
          rescueG.addEventListener("mouseenter", (ev) =>
            showTip(
              ev,
              `临时协同会话 · ${sq.name}`,
              sqCtx !== null
                ? `自动携带组内 ${sqCtx.pointers.length} 条共享指针与简报，完成后可一键同步并封存`
                : "开一个不污染常驻列表的临时协同会话（可先点右侧编辑挂入共享上下文指针）",
            ),
          );
          rescueG.addEventListener("mouseleave", hideTip);
          sg.append(rescueG);
        }

        const editG = svgEl(doc, "g", { class: "t-sq-act t-sq-btn" });
        editG.append(
          svgEl(doc, "rect", {
            x: sq.x + sq.w - 44,
            y: sq.y + 9,
            width: 18,
            height: 18,
            rx: 5,
          }),
        );
        appendSvgIcon(doc, editG, "edit", sq.x + sq.w - 40.5, sq.y + 12.5, 11, "t-sq-ic");
        editG.addEventListener("click", (ev) => {
          ev.stopPropagation();
          hideTip();
          ctx.onEditSquad?.(sq.id);
        });
        editG.addEventListener("mouseenter", (ev) =>
          showTip(ev, `编辑「${sq.name}」`, "重命名、换色或批量勾选小组成员"),
        );
        editG.addEventListener("mouseleave", hideTip);
        sg.append(editG);

        const delG = svgEl(doc, "g", { class: "t-sq-act t-sq-btn is-del" });
        delG.append(
          svgEl(doc, "rect", {
            x: sq.x + sq.w - 23,
            y: sq.y + 9,
            width: 18,
            height: 18,
            rx: 5,
          }),
        );
        appendSvgIcon(doc, delG, "trash", sq.x + sq.w - 19.5, sq.y + 12.5, 11, "t-sq-ic");
        delG.addEventListener("click", (ev) => {
          ev.stopPropagation();
          hideTip();
          ctx.onDeleteSquad?.(sq.id);
        });
        delG.addEventListener("mouseenter", (ev) =>
          showTip(ev, `解散「${sq.name}」`, "只解散编组，席位保留并移回未分组"),
        );
        delG.addEventListener("mouseleave", hideTip);
        sg.append(delG);
      }

      if (sq.collapsed) {
        const members = sq.seatNames
          .map((sn) => ctx.objects.get(sn))
          .filter((o) => o !== undefined);
        const maxDots = 10;
        members.slice(0, maxDots).forEach((mObj, i) => {
          const mst = stateClass(mObj["state"]);
          const fill =
            mst === "failed"
              ? "#ef4444"
              : mst === "blocked"
                ? "#f5b82e"
                : mst === "working"
                  ? "#0ea5e9"
                  : mst === "idle"
                    ? "#10b981"
                    : "#94a3b8";
          const dx = sq.x + 20 + i * 16;
          const dy = sq.y + 52;
          if (mst === "blocked" || mst === "failed") {
            sg.append(
              svgEl(doc, "circle", {
                cx: dx,
                cy: dy,
                r: 6.5,
                fill: "none",
                stroke: fill,
                "stroke-width": 1.3,
              }),
            );
          }
          sg.append(svgEl(doc, "circle", { cx: dx, cy: dy, r: 4, fill }));
        });
        if (members.length > maxDots) {
          const moreT = svgEl(doc, "text", {
            x: sq.x + 20 + maxDots * 16,
            y: sq.y + 55.5,
            class: "t-sq-meta",
          });
          moreT.textContent = `+${members.length - maxDots}`;
          sg.append(moreT);
        }
        const hintT = svgEl(doc, "text", { x: sq.x + 16, y: sq.y + 78, class: "t-sq-hint" });
        hintT.textContent =
          sq.seatNames.length === 0
            ? "空小组 · 点击展开或把席位拖进来"
            : `点击展开 ${sq.seatNames.length} 个席位 · 支持拖入席位`;
        sg.append(hintT);

        if (hasAlert) {
          const ab = svgEl(doc, "g", {
            class: `c-isl-badge${sq.failedCount > 0 ? " is-bad" : ""}`,
          });
          ab.append(
            svgEl(doc, "rect", {
              x: sq.x + sq.w - 58,
              y: sq.y + sq.h - 27,
              width: 46,
              height: 18,
              rx: 5,
            }),
          );
          const at = svgEl(doc, "text", {
            x: sq.x + sq.w - 35,
            y: sq.y + sq.h - 14.5,
            "text-anchor": "middle",
          });
          at.textContent = `${sq.blockedCount + sq.failedCount} 待决`;
          ab.append(at);
          sg.append(ab);
        }
      } else if (sq.seatNames.length === 0) {
        const emptyT = svgEl(doc, "text", {
          x: sq.x + sq.w / 2,
          y: sq.y + sq.h / 2 + 12,
          "text-anchor": "middle",
          class: "t-sq-hint",
        });
        emptyT.textContent = "把席位拖到这里，或点右上角编辑勾选";
        sg.append(emptyT);
      }

      bindDraggable(sg, {
        offsetKey: sq.key,
        multiSelectable: false,
        dragInSelectMode: !sq.ungrouped,
        excludeSnapSeats: new Set(sq.seatNames),
        leadBox: sq,
        onClick: () => {
          if (sq.collapsed) {
            hideTip();
            ctx.onToggleSquadCollapse?.(sq.id);
          }
        },
      });
      svg.append(sg);
    }

    // 3c. Serene Empty-Project Canvas Card (when a brand-new L1 Project has 0 seats & 0 squads)
    if (lay.nodes.length === 0 && lay.squads.length === 0) {
      const ew = 340;
      const eh = 132;
      const ex = Math.round((lay.width - ew) / 2);
      const ey = Math.round(lay.height / 2 - eh / 2 + 16);
      const eg = svgEl(doc, "g", { class: "t-empty-proj" });
      eg.append(
        svgEl(doc, "rect", {
          x: ex,
          y: ey,
          width: ew,
          height: eh,
          rx: 16,
          class: "t-empty-proj-box",
        }),
      );
      appendSvgIcon(doc, eg, "folder-plus", ex + ew / 2 - 11, ey + 20, 22, "t-sq-ic");
      const et = svgEl(doc, "text", {
        x: ex + ew / 2,
        y: ey + 58,
        "text-anchor": "middle",
        class: "t-empty-proj-title",
      });
      et.textContent = "当前项目还没有小团队或席位";
      const es = svgEl(doc, "text", {
        x: ex + ew / 2,
        y: ey + 77,
        "text-anchor": "middle",
        class: "t-sq-hint",
      });
      es.textContent = "先建几个小团队，或从其他项目调入现有 IDE 会话";
      eg.append(et, es);

      if (typeof ctx.onCreateSquad === "function") {
        const b1 = svgEl(doc, "g", { class: "c-isl-quick t-empty-btn" });
        b1.append(svgEl(doc, "rect", { x: ex + 34, y: ey + 92, width: 124, height: 26, rx: 8 }));
        const t1 = svgEl(doc, "text", { x: ex + 96, y: ey + 109, "text-anchor": "middle" });
        t1.textContent = "+ 新建小团队";
        b1.append(t1);
        b1.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ctx.onCreateSquad?.();
        });
        eg.append(b1);
      }
      if (typeof ctx.onImportSeats === "function") {
        const b2 = svgEl(doc, "g", { class: "c-isl-quick t-empty-btn is-alt" });
        b2.append(svgEl(doc, "rect", { x: ex + 174, y: ey + 92, width: 132, height: 26, rx: 8 }));
        const t2 = svgEl(doc, "text", { x: ex + 240, y: ey + 109, "text-anchor": "middle" });
        t2.textContent = "调入现有席位";
        b2.append(t2);
        b2.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ctx.onImportSeats?.();
        });
        eg.append(b2);
      }
      svg.append(eg);
    }

    // 4. Static Rule Skeleton Layer + Operator Link
    const rulesLayer = svgEl(doc, "g", { class: "t-layer-rules" });
    for (const b of lay.busPaths) {
      rulesLayer.append(svgEl(doc, "path", { d: b.d, class: "t-bus" }));
    }
    if (!isPerm) {
      for (const r of lay.rulePaths) {
        const cls = `t-rule${r.kind === "deny" ? " is-deny" : r.kind === "manage" ? " is-manage" : ""}${r.used ? "" : " is-unused"}`;
        rulesLayer.append(
          svgEl(doc, "path", {
            d: r.d,
            class: cls,
            "data-from": r.from,
            "data-to": r.to,
          }),
        );
      }
      if (lay.operator.linkPath !== null) {
        rulesLayer.append(svgEl(doc, "path", { d: lay.operator.linkPath, class: "t-op-link" }));
      }
    }
    svg.append(rulesLayer);

    // 5. Flow Layer (Flow mode) OR Permission Governance X-Ray Layer (Permission Lens!)
    const flowLayer = svgEl(doc, "g", { class: "t-layer-flow" });
    const pillLayer = svgEl(doc, "g", { class: "t-layer-pills" });

    if (isPerm && permMatrix !== null) {
      const fromBox = lay.anchors.get(ctx.permActor);
      if (fromBox !== undefined) {
        const fcx = fromBox.x + fromBox.w / 2;
        const fcy = fromBox.y + fromBox.h / 2;
        let idx = 0;
        for (const [toName, rel] of permMatrix.outgoing) {
          if (rel.effect === "isolated") continue;
          const toBox = lay.anchors.get(toName);
          if (toBox === undefined || toBox === fromBox) continue;
          const tcx = toBox.x + toBox.w / 2;
          const tcy = toBox.y + toBox.h / 2;
          const dx = tcx - fcx;
          const dy = tcy - fcy;

          // Route cleanly from perimeter anchor points with gentle alternating curvature
          const horiz = Math.abs(dx) >= Math.abs(dy);
          const sx = horiz ? (dx >= 0 ? fromBox.x + fromBox.w : fromBox.x) : fcx;
          const sy = horiz ? fcy : dy >= 0 ? fromBox.y + fromBox.h : fromBox.y;
          const ex = horiz ? (dx >= 0 ? toBox.x : toBox.x + toBox.w) : tcx;
          const ey = horiz ? tcy : dy >= 0 ? toBox.y : toBox.y + toBox.h;
          const bend = (idx++ % 2 === 0 ? -1 : 1) * 22;
          const cx = Math.round((sx + ex) / 2 + (horiz ? 0 : bend));
          const cy = Math.round((sy + ey) / 2 + (horiz ? bend : 0));
          const d = `M ${Math.round(sx)} ${Math.round(sy)} Q ${cx} ${cy} ${Math.round(ex)} ${Math.round(ey)}`;

          const tierCls =
            rel.effect === "deny"
              ? "is-deny"
              : rel.maxDeliver === "passive"
                ? "is-passive"
                : rel.maxDeliver === "turn"
                  ? "is-turn"
                  : "is-now";
          const marker =
            rel.effect === "deny"
              ? "url(#arr-bad)"
              : rel.maxDeliver === "passive"
                ? "url(#arr-gold)"
                : rel.maxDeliver === "turn"
                  ? "url(#arr-ok)"
                  : "url(#arr-blue)";
          const isDryProbe =
            ctx.permDryTarget !== undefined &&
            ctx.permDryTarget === toName &&
            ctx.permDryVerdict !== undefined &&
            ctx.permDryVerdict !== null;
          const edgeCls = [
            "t-perm-edge",
            tierCls,
            ctx.permAnimateDraw ? "is-drawing" : "",
            isDryProbe ? `is-dry-probe probe-${ctx.permDryVerdict}` : "",
          ]
            .filter(Boolean)
            .join(" ");
          const edgeEl = svgEl(doc, "path", {
            d,
            class: edgeCls,
            pathLength: 100,
            "data-perm-to": toName,
            "marker-end": marker,
          });
          if (ctx.permAnimateDraw) {
            edgeEl.style.setProperty("--stagger", `${(idx - 1) * 24}ms`);
          }
          flowLayer.append(edgeEl);

          // Crisp governance tier badge staggered cleanly along the channel so sibling labels never stack!
          const tPos = horiz ? 0.44 + ((idx - 1) % 3) * 0.13 : 0.48;
          const invT = 1 - tPos;
          const mx = Math.round(invT * invT * sx + 2 * invT * tPos * cx + tPos * tPos * ex);
          const my = Math.round(invT * invT * sy + 2 * invT * tPos * cy + tPos * tPos * ey);
          const label =
            rel.effect === "deny"
              ? "✕ DENY"
              : rel.canManage
                ? `${rel.maxDeliver ?? "allow"} · ⚡`
                : (rel.maxDeliver ?? "allow");
          const bw = Math.max(38, label.length * 6.4 + 12);
          const bg = svgEl(doc, "g", {
            class: `t-perm-badge ${tierCls}${ctx.permAnimateDraw ? " is-drawing" : ""}`,
          });
          if (ctx.permAnimateDraw) {
            bg.style.setProperty("--stagger", `${(idx - 1) * 24 + 90}ms`);
          }
          bg.append(
            svgEl(doc, "rect", { x: mx - bw / 2, y: my - 9, width: bw, height: 18, rx: 9 }),
          );
          const bt = svgEl(doc, "text", { x: mx, y: my + 3, "text-anchor": "middle" });
          bt.textContent = label;
          bg.append(bt);
          bg.addEventListener("mousemove", (e) =>
            showTip(
              e,
              `${ctx.permActor === "__person__" ? "你" : `@${ctx.permActor}`} → @${toName}`,
              rel.ruleSource,
            ),
          );
          bg.addEventListener("mouseleave", hideTip);
          pillLayer.append(bg);
        }
      }
    } else {
      const hasThreadFocus = ctx.highlightedThread !== null;
      for (const fp of lay.flowPaths) {
        const isDim =
          (hasThreadFocus && !fp.highlighted) ||
          (ctx.highlightAccount !== null &&
            hiSeats !== null &&
            !hiSeats.has(fp.from) &&
            !hiSeats.has(fp.to));
        const cls = [
          "t-flow",
          fp.conditional ? "is-cond" : "",
          fp.boundary === "cross_user"
            ? "is-cross-user"
            : fp.boundary === "cross_device"
              ? "is-cross-dev"
              : "",
          fp.live && !fp.conditional ? "is-live" : "",
          fp.highlighted ? "is-hi" : "",
          isDim ? "is-dim" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const showArrow = fp.highlighted || fp.conditional || fp.boundary === "cross_user";
        const marker = fp.conditional
          ? "url(#arr-indigo)"
          : fp.boundary === "cross_user"
            ? "url(#arr-gold)"
            : "url(#arr-blue)";
        flowLayer.append(
          svgEl(doc, "path", {
            d: fp.d,
            class: cls,
            "data-from": fp.from,
            "data-to": fp.to,
            ...(showArrow ? { "marker-end": marker } : {}),
          }),
        );

        if (fp.conditional && fp.condId !== null) {
          const cg = svgEl(doc, "g", { class: "t-cond-pill", "data-cond-id": fp.condId });
          const pw = 66;
          const ph = 20;
          cg.append(
            svgEl(doc, "rect", {
              x: fp.mx - pw / 2,
              y: fp.my - ph / 2,
              width: pw,
              height: ph,
              rx: 10,
            }),
          );
          appendSvgIcon(doc, cg, "hourglass", fp.mx - pw / 2 + 6, fp.my - 5.5, 11);
          const ct = svgEl(doc, "text", { x: fp.mx - pw / 2 + 20, y: fp.my + 3.5 });
          ct.textContent = `等${fp.waitCount} ▶`;
          cg.append(ct);
          const cid = fp.condId;
          cg.addEventListener("click", (e) => {
            e.stopPropagation();
            hideTip();
            ctx.onReleaseCond(cid, cg);
          });
          cg.addEventListener("mousemove", (e) =>
            showTip(
              e,
              `条件派发 → @${fp.to}`,
              `等待 ${fp.waitCount} 项前置完成。点击立即放行投递 ▶`,
            ),
          );
          cg.addEventListener("mouseleave", hideTip);
          pillLayer.append(cg);
        }
      }
    }
    svg.append(flowLayer);

    // 6. Cross-User Airlock Valves carved into the Security Membrane (Flow mode clickable -> Permission Dry-Run!)
    if (!isPerm) {
      for (const gate of lay.gates) {
        const isTurn = gate.maxDeliver === "turn" || gate.maxDeliver === "now";
        const gg = svgEl(doc, "g", {
          class: `t-airlock${isTurn ? " is-turn" : ""}`,
          "data-airlock": gate.id,
        });
        const aw = 104;
        const ah = 28;
        const ax = Math.round(gate.x + gate.w / 2 - aw / 2);
        const ay = Math.round(gate.y + gate.h / 2 - ah / 2);
        gg.append(
          svgEl(doc, "rect", {
            x: ax,
            y: ay,
            width: aw,
            height: ah,
            rx: 14,
            class: "t-airlock-body",
          }),
        );
        appendSvgIcon(doc, gg, "airlock", ax + 8, ay + 8, 12);
        const gt = svgEl(doc, "text", { x: ax + 24, y: ay + 17.5, class: "t-airlock-tier" });
        gt.textContent = gate.maxDeliver === "passive" ? "passive 气闸" : `${gate.maxDeliver} 气闸`;
        gg.append(gt);
        gg.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onInspectAirlock(gate);
        });
        gg.addEventListener("mousemove", (e) =>
          showTip(
            e,
            `跨人气闸 · 最高 ${gate.maxDeliver}`,
            `${gate.fromUser} ↔ ${gate.toUser}（放行 ${gate.seats.length} 席位）· 点击打开权限透镜与 Dry-Run 试探`,
          ),
        );
        gg.addEventListener("mouseleave", hideTip);
        svg.append(gg);
      }
    }

    // 7. Human Operator Medallion (`YOU`) — Circular gold command anchor!
    const op = lay.operator;
    const isOpActor = isPerm && ctx.permActor === "__person__";
    const opg = svgEl(doc, "g", {
      class: `t-operator${isOpActor ? " perm-actor" : ""}`,
      "data-operator": op.name,
      "data-drag-key": "op:you",
    });
    opg.append(svgEl(doc, "circle", { cx: op.cx, cy: op.cy, r: op.r + 5, class: "t-op-halo" }));
    opg.append(svgEl(doc, "circle", { cx: op.cx, cy: op.cy, r: op.r - 1, class: "t-op-core" }));
    appendSvgIcon(doc, opg, "person", op.cx - 7, op.cy - 12, 14, "t-encl-ic");
    const opTxt = svgEl(doc, "text", {
      x: op.cx,
      y: op.cy + 13,
      "text-anchor": "middle",
      class: "t-op-label",
    });
    opTxt.textContent = "YOU";
    opg.append(opTxt);
    bindDraggable(opg, {
      offsetKey: "op:you",
      multiSelectable: true,
      leadBox: op,
      onClick: () => {
        hideTip();
        if (isPerm) ctx.onSelectPermActor("__person__");
        else ctx.onClickOperator();
      },
    });
    opg.addEventListener("mousemove", (e) => {
      if (viewportEl.classList.contains("is-dragging-node")) return;
      showTip(
        e,
        `人类操作者 · ${op.name} (YOU)`,
        isPerm
          ? "点击以「你」为主体透视本域直发权限与跨人隔离边界"
          : "指挥闭环起点与决策终点 · 点击快速唤起 ⌘K 指令台（可拖拽）",
      );
    });
    opg.addEventListener("mouseleave", hideTip);
    svg.append(opg);

    // 8. Inbound Sources — Pointed Signal Intake Wedges (NOT boxes!)
    for (const s of lay.sources) {
      const off = s.obj["state"] !== "connected";
      const dim = isPerm || (hiSeats !== null && !hiSeats.has(s.name));
      const srcKey = `src:${s.name}`;
      const isMulti = ctx.selectedNodes.has(srcKey);
      const sg = svgEl(doc, "g", {
        class: `t-src${off ? " is-off" : ""}${dim ? " is-dim" : ""}${isMulti ? " is-multi-sel" : ""}`,
        "data-source": s.name,
        "data-drag-key": srcKey,
      });
      sg.append(
        svgEl(doc, "polygon", {
          points: intakeWedgePoints(s.x, s.y, s.w, s.h),
          class: "t-src-shape",
        }),
      );
      appendSvgIcon(doc, sg, "source", s.x + 8, s.y + 9, 12, "t-node-ic");
      const st = svgEl(doc, "text", { x: s.x + 23, y: s.y + 18.5 });
      st.textContent = visible(clip(s.name, 9));
      sg.append(st);
      sg.append(
        svgEl(doc, "circle", {
          cx: s.x + s.w - 13,
          cy: s.y + s.h / 2,
          r: 2.8,
          class: off ? "t-dot-stopped" : "t-dot-idle",
        }),
      );
      bindDraggable(sg, {
        offsetKey: srcKey,
        multiSelectable: true,
        leadBox: s,
        onClick: (upEv) => {
          if (upEv.shiftKey) ctx.onToggleNodeSelect(srcKey);
        },
      });
      sg.addEventListener("mousemove", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        showTip(
          e,
          `外部信号口 · ${s.name}`,
          off ? "已断开（单向入站触发口，可拖拽）" : "已连接（外部事件单向注入，可拖拽）",
        );
      });
      sg.addEventListener("mouseleave", hideTip);
      svg.append(sg);
    }

    // 9. Wildcard Pool Modules — Radial Swarm Cluster (circular hive, NOT stacked rectangle!)
    for (const p of lay.pools) {
      const anyHi = hiSeats !== null && p.seats.some((s) => hiSeats.has(String(s["seat"])));
      const isDim = isPerm ? false : hiSeats !== null && !anyHi;
      const poolKey = `pool:${p.key}`;
      const isMulti = ctx.selectedNodes.has(poolKey);
      const pg = svgEl(doc, "g", {
        class: `t-pool${isDim ? " is-dim" : ""}${isMulti ? " is-multi-sel" : ""}`,
        "data-pool-key": p.key,
        "data-drag-key": poolKey,
      });
      const rCx = p.x + 30;
      const rCy = p.y + p.h / 2;
      // Capsule backing + circular swarm ring on left
      pg.append(
        svgEl(doc, "rect", {
          x: p.x + 14,
          y: p.y + 4,
          width: p.w - 14,
          height: p.h - 8,
          rx: 24,
          class: "t-pool-box",
        }),
      );
      pg.append(svgEl(doc, "circle", { cx: rCx, cy: rCy, r: 24, class: "t-pool-ring-outer" }));
      pg.append(svgEl(doc, "circle", { cx: rCx, cy: rCy, r: 19, class: "t-pool-ring" }));

      // Live orbiting dots inside the radial swarm ring!
      const dots = p.seats.slice(0, 8);
      dots.forEach((s, i) => {
        const a = (i / Math.max(1, dots.length)) * Math.PI * 2 - Math.PI / 2;
        const dx = rCx + Math.cos(a) * 11.5;
        const dy = rCy + Math.sin(a) * 11.5;
        pg.append(
          svgEl(doc, "circle", {
            cx: dx,
            cy: dy,
            r: 2.6,
            class: `t-dot-${stateClass(s["state"])}`,
          }),
        );
      });
      const cntTxt = svgEl(doc, "text", {
        x: rCx,
        y: rCy + 3.5,
        "text-anchor": "middle",
        class: "t-pool-title",
      });
      cntTxt.textContent = String(p.seats.length);
      pg.append(cntTxt);

      const pt = svgEl(doc, "text", { x: p.x + 58, y: p.y + 24, class: "t-pool-title" });
      pt.textContent = visible(p.prefix);
      pg.append(pt);

      const sub = svgEl(doc, "text", { x: p.x + 58, y: p.y + 40, class: "t-pool-cnt" });
      sub.textContent = `${p.working}忙 · ${p.idle}闲 · 展开`;
      pg.append(sub);

      bindDraggable(pg, {
        offsetKey: poolKey,
        multiSelectable: true,
        leadBox: p,
        onClick: (upEv) => {
          hideTip();
          if (upEv.shiftKey) ctx.onToggleNodeSelect(poolKey);
          else ctx.onTogglePool(p.key);
        },
      });
      pg.addEventListener("mousemove", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        showTip(
          e,
          `${p.prefix} 集群蜂巢 (${p.seats.length} 席位)`,
          `忙 ${p.working} · 闲 ${p.idle} · 停 ${p.stopped}。点击就地展开全部席位，按住可拖拽。`,
        );
      });
      pg.addEventListener("mouseleave", hideTip);
      svg.append(pg);
    }

    // Zero-re-render hover & drag silk-filament focus:
    // Illuminates BOTH live message flows (.t-flow, animated gradient silk) AND static topology links
    // (.t-rule, soft solid tether) so EVERY managed seat shows its connection to Hub on hover or drag!
    /** @param {string | null} seatName */
    const setHoverSeatFocus = (seatName) => {
      if (isPerm) return;
      const active = seatName !== null;
      svg.classList.toggle("is-seat-hover", active);
      /** @type {Set<string>} */
      const peers = new Set();
      /** @type {Set<string>} */
      const activeFlowPairs = new Set();
      if (seatName !== null) peers.add(seatName);
      for (const fpEl of flowLayer.querySelectorAll(".t-flow[data-from]")) {
        const from = fpEl.getAttribute("data-from") ?? "";
        const to = fpEl.getAttribute("data-to") ?? "";
        const hit = seatName !== null && (from === seatName || to === seatName);
        fpEl.classList.toggle("is-hover-hi", hit);
        if (hit) {
          peers.add(from);
          peers.add(to);
          activeFlowPairs.add([from, to].sort().join("|"));
        }
      }
      /** @type {Set<string>} */
      const shownRulePairs = new Set();
      for (const rEl of rulesLayer.querySelectorAll(".t-rule[data-from]")) {
        const from = rEl.getAttribute("data-from") ?? "";
        const to = rEl.getAttribute("data-to") ?? "";
        const pairKey = [from, to].sort().join("|");
        const hit =
          seatName !== null &&
          (from === seatName || to === seatName) &&
          !activeFlowPairs.has(pairKey) &&
          !shownRulePairs.has(pairKey);
        rEl.classList.toggle("is-hover-hi", hit);
        if (hit) {
          peers.add(from);
          peers.add(to);
          shownRulePairs.add(pairKey);
        }
      }
      for (const nEl of svg.querySelectorAll(".t-node[data-seat]")) {
        const s = nEl.getAttribute("data-seat") ?? "";
        nEl.classList.toggle("is-hover-peer", seatName !== null && peers.has(s));
      }
      for (const gEl of svg.querySelectorAll(".t-ghost-slot[data-ghost-seat]")) {
        const s = gEl.getAttribute("data-ghost-seat") ?? "";
        gEl.classList.toggle("is-hi", seatName !== null && s === seatName);
      }
      if (swimlaneEl !== null) {
        for (const cEl of swimlaneEl.querySelectorAll(".attn-card[data-seat]")) {
          const s = cEl.getAttribute("data-seat") ?? "";
          cEl.classList.toggle("is-hi", seatName !== null && s === seatName);
        }
      }
    };
    activeSetHover = setHoverSeatFocus;

    // 9b. Fixed Spatial Ghost Footprints for seats elevated into the Top Full-Width Swimlane
    if (lay.attentionGhosts.length > 0 && !isPerm) {
      const ghostLayer = svgEl(doc, "g", { class: "t-layer-ghosts" });
      for (const gh of lay.attentionGhosts) {
        const gg = svgEl(doc, "g", {
          class: `t-ghost-slot${ctx.selectedNodes.has(gh.seat) ? " is-multi-sel" : ""}`,
          "data-seat": gh.seat,
          "data-ghost-seat": gh.seat,
        });
        gg.append(
          svgEl(doc, "rect", {
            x: gh.x,
            y: gh.y,
            width: gh.w,
            height: gh.h,
            rx: 8,
            class: "t-ghost-box",
          }),
        );
        const gt = svgEl(doc, "text", {
          x: gh.x + gh.w / 2,
          y: gh.y + gh.h / 2 + 3.5,
          "text-anchor": "middle",
          class: "t-ghost-lbl",
        });
        gt.textContent = `↑ ${clip(gh.title, 14)}`;
        gg.append(gt);
        gg.addEventListener("mouseenter", () => setHoverSeatFocus(gh.seat));
        gg.addEventListener("mouseleave", () => {
          setHoverSeatFocus(null);
          hideTip();
        });
        gg.addEventListener("mousemove", (e) => {
          showTip(e, `${gh.title} · 已置顶至「需要你」`, "原固定席位保留不变，点击直接打开详情");
        });
        gg.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
        });
        gg.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onSelectSeat(gh.seat);
        });
        ghostLayer.append(gg);
      }
      svg.append(ghostLayer);
    }

    // 10. Hub Command Core (Octagonal Nucleus) & Seat Pods (Tactile Capsules)
    let nodeClipIdx = 0;
    for (const n of lay.nodes) {
      if (n.elevated && !isPerm) continue;
      const st = stateClass(n.obj["state"]);
      const isSel = ctx.selectedSeat === n.name;
      const isMulti = ctx.selectedNodes.has(n.name);
      const isHi = hiSeats?.has(n.name) ?? false;
      const hasUnreadComp = !n.isBlackbox && isSeatUnreadCompletion(n.obj, ctx.ackedCompletions);
      const unreadComp = hasUnreadComp ? seatCompletion(n.obj) : null;
      const activePass =
        !ctx.activeOnly ||
        st === "working" ||
        st === "blocked" ||
        st === "failed" ||
        hasUnreadComp ||
        n.isHub;

      // Permission Lens role classes
      let permCls = "";
      let showManageRing = false;
      if (isPerm && permMatrix !== null) {
        if (ctx.permActor === n.name) permCls = "perm-actor";
        else {
          const rel = permMatrix.outgoing.get(n.name);
          if (rel === undefined || rel.effect === "isolated") permCls = "perm-isolated";
          else if (rel.effect === "deny") permCls = "perm-deny";
          else if (rel.canManage) {
            permCls = "perm-manage";
            showManageRing = true;
          } else permCls = "perm-allow";
        }
      }
      const isDim = !isPerm && ((hiSeats !== null && !isHi) || !activePass);

      const isDryTarget =
        isPerm &&
        ctx.permDryTarget !== undefined &&
        ctx.permDryTarget === n.name &&
        ctx.permDryVerdict !== undefined &&
        ctx.permDryVerdict !== null;

      const ephMeta = !n.isBlackbox ? extractSeatEphemeral(n.obj) : null;
      const isEphemeral =
        !n.isHub && !n.isBlackbox && (ephMeta !== null || Boolean(ctx.ephemeralSeats?.has(n.name)));

      const ng = svgEl(doc, "g", {
        class: [
          "t-node",
          `st-${st}`,
          n.isHub ? "is-hub" : "",
          n.elevated ? "is-elevated" : "",
          n.isBlackbox ? "is-blackbox" : "",
          isEphemeral ? "is-ephemeral" : "",
          hasUnreadComp ? "is-unread-done" : "",
          unreadComp?.kind === "needs_input" ? "is-unread-ask" : "",
          isSel && !isPerm ? "is-selected" : "",
          isMulti ? "is-multi-sel" : "",
          isHi ? "is-hi" : "",
          isDim ? "is-dim" : "",
          permCls,
          isDryTarget ? `is-dry-target probe-${ctx.permDryVerdict}` : "",
        ]
          .filter(Boolean)
          .join(" "),
        "data-seat": n.name,
        "data-drag-key": n.name,
      });

      if (showManageRing) {
        ng.append(
          svgEl(doc, "rect", {
            x: n.x - 4,
            y: n.y - 4,
            width: n.w + 8,
            height: n.h + 8,
            rx: 10,
            class: "t-perm-manage-ring",
          }),
        );
      }

      const hostKey = hostIconName(typeof n.obj["host"] === "string" ? n.obj["host"] : null);
      if (n.isHub) {
        // Sculptural Octagonal Hub Command Core + subtle outer halo!
        ng.append(
          svgEl(doc, "polygon", {
            points: octagonPoints(n.x - 5, n.y - 5, n.w + 10, n.h + 10, 15),
            class: "t-hub-halo",
          }),
        );
        ng.append(
          svgEl(doc, "polygon", {
            points: octagonPoints(n.x, n.y, n.w, n.h, 12),
            class: "t-hub-core t-node-box",
          }),
        );
        ng.append(
          svgEl(doc, "rect", {
            x: n.x + 18,
            y: n.y + 1,
            width: n.w - 36,
            height: 2.5,
            rx: 1.5,
            class: "t-stripe-hub",
          }),
        );
      } else {
        // Architectural Micro-Radius Seat Pod (`rx: 8`)
        ng.append(
          svgEl(doc, "rect", {
            x: n.x,
            y: n.y,
            width: n.w,
            height: n.h,
            rx: 8,
            class: "t-node-box",
          }),
        );
        // White-base GPU-composited clipped gradient sheen for active states (no harsh outlines!)
        if (!n.isBlackbox) {
          const sheenKind =
            st === "failed"
              ? "failed"
              : st === "blocked" || unreadComp?.kind === "needs_input"
                ? "ask"
                : st === "working"
                  ? "working"
                  : hasUnreadComp
                    ? "done"
                    : null;
          if (sheenKind !== null) {
            const cid = `bat-nclip-${nodeClipIdx++}`;
            const cp = svgEl(doc, "clipPath", { id: cid });
            cp.append(svgEl(doc, "rect", { x: n.x, y: n.y, width: n.w, height: n.h, rx: 8 }));
            defs.append(cp);
            const sheenG = svgEl(doc, "g", {
              "clip-path": `url(#${cid})`,
              "pointer-events": "none",
            });
            const gradId =
              sheenKind === "failed"
                ? "bat-wash-fail"
                : sheenKind === "ask"
                  ? "bat-wash-ask"
                  : sheenKind === "working"
                    ? "bat-wash-working"
                    : "bat-wash-done";
            sheenG.append(
              svgEl(doc, "rect", {
                x: n.x - n.w,
                y: n.y,
                width: n.w * 3,
                height: n.h,
                fill: `url(#${gradId})`,
                class: `t-state-sheen is-${sheenKind}`,
              }),
            );
            ng.append(sheenG);
          }
        }
        if (!n.isBlackbox) {
          ng.append(
            svgEl(doc, "rect", {
              x: n.x + 2,
              y: n.y + 12,
              width: 2.5,
              height: n.h - 24,
              rx: 1.5,
              class: `t-stripe-${hostKey}`,
            }),
          );
        }
      }

      const liveSeatTitle = !n.isBlackbox ? seatTitle(n.obj, n.name) : null;
      const clipVisual = (/** @type {string} */ s, /** @type {number} */ maxUnits) => {
        let units = 0;
        let out = "";
        for (const ch of s) {
          const w = ch.charCodeAt(0) > 0x2e7f ? 1.75 : 1;
          if (units + w > maxUnits) return `${out.trimEnd()}…`;
          out += ch;
          units += w;
        }
        return out;
      };

      let textLeft = n.x + 14;
      if (!n.isBlackbox) {
        const avPadY = n.isHub ? 11 : 9;
        const avSize = Math.max(26, n.h - avPadY * 2);
        const avX = n.x + (n.isHub ? 13 : 10);
        const avY = n.y + avPadY;
        textLeft = avX + avSize + 9;
        const avCfg = getSeatAvatar(n.name, {
          line: ctx.line ?? null,
          title: liveSeatTitle,
          isHub: n.isHub,
        });
        const avSlot = appendSvgPeekingAvatar(doc, ng, avCfg, {
          x: avX,
          y: avY,
          w: avSize,
          h: avSize,
          rx: 6,
          state: st,
          seat: n.name,
        });
        if (ctx.onCustomizeAvatar !== undefined) {
          avSlot.addEventListener("pointerdown", (e) => {
            e.stopPropagation();
          });
          avSlot.addEventListener("click", (e) => {
            e.stopPropagation();
            ctx.onCustomizeAvatar?.(n.name, avSlot);
          });
        }
        const dotX = avX + avSize - 2;
        const dotY = avY + avSize - 2;
        if (st === "working" || st === "blocked" || st === "failed") {
          ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 3.6, class: `t-beacon ${st}` }));
        }
        ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 2.9, class: `t-dot-${st}` }));

        const nm = svgEl(doc, "text", {
          x: textLeft,
          y: n.y + (n.isHub ? 25 : 22),
          class: "t-node-name",
        });
        nm.textContent = visible(
          liveSeatTitle !== null
            ? clipVisual(liveSeatTitle, n.isHub ? 16 : 11)
            : clip(n.name, n.isHub ? 13 : 10),
        );
        ng.append(nm);
      } else {
        const dotX = n.x + (n.isHub ? 18 : 15);
        const dotY = n.y + (n.isHub ? 22 : 19);
        if (st === "working" || st === "blocked" || st === "failed") {
          ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 4, class: `t-beacon ${st}` }));
        }
        ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 3.5, class: `t-dot-${st}` }));
        const nm = svgEl(doc, "text", { x: dotX + 10, y: dotY + 4, class: "t-node-name" });
        nm.textContent = visible(clip(n.name, n.isHub ? 16 : 14));
        ng.append(nm);
      }

      if (showManageRing) {
        appendSvgIcon(doc, ng, "power", n.x + n.w - 22, n.y + 12, 13, "t-node-ic");
      } else if (!n.isBlackbox) {
        appendSvgIcon(
          doc,
          ng,
          n.isHub ? "hub" : hostKey,
          n.x + n.w - 22,
          n.y + (n.isHub ? 14 : 12),
          13,
          "t-node-ic",
        );
      } else {
        appendSvgIcon(doc, ng, "lock", n.x + n.w - 20, n.y + 13, 11, "t-node-ic");
      }

      // Unread natural turn completion corner badge (emerald ✓ or warm amber ?)
      if (hasUnreadComp && unreadComp !== null) {
        const isAsk = unreadComp.kind === "needs_input";
        const bx = n.x + n.w - 4;
        const by = n.y + 2;
        const ug = svgEl(doc, "g", {
          class: `t-unread-badge${isAsk ? " is-ask" : ""}`,
          "pointer-events": "none",
        });
        ug.append(
          svgEl(doc, "circle", { cx: bx, cy: by, r: 9.5, class: "t-unread-halo" }),
          svgEl(doc, "circle", { cx: bx, cy: by, r: 7, class: "t-unread-dot" }),
        );
        appendSvgIcon(doc, ug, isAsk ? "question" : "check", bx - 4.5, by - 4.5, 9, "t-unread-ic");
        ng.append(ug);
      }

      // D2 45° lineless flat rescue flame badge on top-right shoulder of ephemeral collaborative seats
      if (isEphemeral) {
        const fg = svgEl(doc, "g", {
          class: "t-rescue-flame",
          "data-ephemeral-seat": n.name,
        });
        const fx = n.x + n.w - (hasUnreadComp ? 38 : 22);
        const fy = n.y - 16;
        appendSvgRescueFlame(doc, fg, fx, fy, 26, "t-rescue-glyph");
        fg.addEventListener("mousemove", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(
            e,
            "临时协同会话（救火）",
            ephMeta?.taskTitle
              ? `${ephMeta.taskTitle} · 点击进入同步与封存`
              : "独立临时上下文 · 完成后可一键同步同伴并封存",
          );
        });
        fg.addEventListener("mouseleave", hideTip);
        fg.addEventListener("pointerdown", (e) => e.stopPropagation());
        fg.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onSelectSeat(n.name);
        });
        ng.append(fg);
      }

      // External Dream Cloud floating above the seat's top-right shoulder (100% decoupled from avatar!)
      // Pure lineless flat puffy silhouette (zero stroke/border) matching Batolin's flat shape critters.
      const seatBg = !n.isBlackbox ? seatBackground(n.obj) : null;
      if (seatBg !== null) {
        const allPaused = seatBg.count === 0 && seatBg.pausedCount > 0;
        const cloudRight = n.x + n.w - (hasUnreadComp ? 22 : 6) - (isEphemeral ? 24 : 0);
        const wide = seatBg.count >= 10;
        const cloudW = wide ? 36 : 32;
        const cx0 = cloudRight - cloudW;
        const cy0 = n.y - 21;
        const cg = svgEl(doc, "g", {
          class: `t-dream-cloud${allPaused ? " is-paused" : ""}`,
          "data-dream-seat": n.name,
        });
        // Two plump borderless thought-bubble droplets rising cleanly from the pod shoulder
        cg.append(
          svgEl(doc, "circle", {
            cx: cx0 + 7.5,
            cy: n.y - 1.2,
            r: 1.5,
            class: "t-dream-dot",
          }),
          svgEl(doc, "circle", {
            cx: cx0 + 11.2,
            cy: n.y - 5.2,
            r: 2.4,
            class: "t-dream-dot",
          }),
          // Plump, pillowy 3-puff lineless cloud silhouette (zero stroke)
          svgEl(doc, "path", {
            d: wide
              ? `M ${cx0 + 8.5} ${cy0 + 17.5} H ${cx0 + 27.5} C ${cx0 + 32.6} ${cy0 + 17.5} ${cx0 + 35.5} ${cy0 + 14.3} ${cx0 + 35.5} ${cy0 + 10.6} C ${cx0 + 35.5} ${cy0 + 7.2} ${cx0 + 32.9} ${cy0 + 4.4} ${cx0 + 29.2} ${cy0 + 4.2} C ${cx0 + 27.6} ${cy0 + 0.6} ${cx0 + 23.6} ${cy0 - 1.2} ${cx0 + 19.2} ${cy0 - 0.6} C ${cx0 + 16.2} ${cy0 - 2.2} ${cx0 + 11.4} ${cy0 - 0.8} ${cx0 + 9.6} ${cy0 + 3.2} C ${cx0 + 4.8} ${cy0 + 3.4} ${cx0 + 1} ${cy0 + 6.7} ${cx0 + 1} ${cy0 + 10.8} C ${cx0 + 1} ${cy0 + 14.8} ${cx0 + 4.2} ${cy0 + 17.5} ${cx0 + 8.5} ${cy0 + 17.5} Z`
              : `M ${cx0 + 8} ${cy0 + 17.5} H ${cx0 + 24} C ${cx0 + 28.8} ${cy0 + 17.5} ${cx0 + 31.6} ${cy0 + 14.3} ${cx0 + 31.6} ${cy0 + 10.6} C ${cx0 + 31.6} ${cy0 + 7.2} ${cx0 + 29.1} ${cy0 + 4.5} ${cx0 + 25.6} ${cy0 + 4.2} C ${cx0 + 24.2} ${cy0 + 0.5} ${cx0 + 20.3} ${cy0 - 1.2} ${cx0 + 16.4} ${cy0 - 0.5} C ${cx0 + 13.6} ${cy0 - 2.0} ${cx0 + 9.6} ${cy0 - 0.5} ${cx0 + 8.2} ${cy0 + 3.3} C ${cx0 + 4.0} ${cy0 + 3.6} ${cx0 + 1} ${cy0 + 6.8} ${cx0 + 1} ${cy0 + 10.8} C ${cx0 + 1} ${cy0 + 14.8} ${cx0 + 3.9} ${cy0 + 17.5} ${cx0 + 8} ${cy0 + 17.5} Z`,
            class: "t-dream-body",
          }),
        );
        if (allPaused) {
          const px = cx0 + (wide ? 18.2 : 16.3);
          const py = cy0 + 6.4;
          cg.append(
            svgEl(doc, "rect", {
              x: px - 3.2,
              y: py,
              width: 2.2,
              height: 6.8,
              rx: 1.1,
              class: "t-dream-pause-bar",
            }),
            svgEl(doc, "rect", {
              x: px + 1,
              y: py,
              width: 2.2,
              height: 6.8,
              rx: 1.1,
              class: "t-dream-pause-bar",
            }),
          );
        } else {
          const cTxt = svgEl(doc, "text", {
            x: cx0 + (wide ? 18.3 : 16.4),
            y: cy0 + 13.4,
            "text-anchor": "middle",
            class: "t-dream-cnt",
          });
          cTxt.textContent = String(seatBg.count);
          cg.append(cTxt);
        }
        const tipTitle = allPaused
          ? `☁ 后台定时已暂停 (${seatBg.pausedCount})`
          : `☁ 后台任务运行中 (${seatBg.count})`;
        const tipLines =
          seatBg.items.length > 0
            ? seatBg.items
                .slice(0, 3)
                .map((it) => `${it.paused ? "⏸" : "•"} ${it.label}`)
                .join(" / ")
            : seatBg.summary;
        cg.addEventListener("mousemove", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(e, tipTitle, `${tipLines} · 点击打开后台任务管理`);
        });
        cg.addEventListener("mouseleave", hideTip);
        cg.addEventListener("pointerdown", (e) => e.stopPropagation());
        cg.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onSelectSeat(n.name);
        });
        ng.append(cg);
      }

      // 0034 primary.list visual anchor star on owned primary seats
      if (!n.isBlackbox && ctx.primarySeats?.has(n.name)) {
        appendSvgIcon(
          doc,
          ng,
          "star-solid",
          n.x + n.w - 36,
          n.y + (n.isHub ? 15 : 13.5),
          9,
          "t-primary-star",
        );
      }

      const signals =
        /** @type {{ steps?: { done?: number, total?: number, current?: string }, activity?: { last_tool?: string } } | undefined} */ (
          n.obj["signals"]
        );
      const preview =
        /** @type {{ steps?: { done?: number, total?: number }, host?: string } | undefined} */ (
          n.obj["transparent_preview"]
        );
      const steps = !n.isBlackbox
        ? (signals?.steps ?? (n.isForeign ? preview?.steps : undefined))
        : undefined;

      if (st === "blocked" || st === "failed") {
        const ag = svgEl(doc, "g", { class: `t-alert-pill${st === "failed" ? " is-bad" : ""}` });
        ag.append(
          svgEl(doc, "rect", {
            x: n.x + n.w - 40,
            y: n.y + n.h - 21,
            width: 30,
            height: 15,
            rx: 4,
          }),
        );
        const attention = /** @type {{ kind?: string } | undefined} */ (n.obj["attention"]);
        const aIcon =
          st === "failed" ? "alert" : attention?.kind === "question" ? "question" : "permission";
        appendSvgIcon(doc, ag, aIcon, n.x + n.w - 30.5, n.y + n.h - 19, 11);
        ng.append(ag);
      } else if (
        steps !== undefined &&
        typeof steps.done === "number" &&
        typeof steps.total === "number"
      ) {
        const sg = svgEl(doc, "g", { class: "t-step-pill" });
        sg.append(
          svgEl(doc, "rect", {
            x: n.x + n.w - 40,
            y: n.y + n.h - 20,
            width: 30,
            height: 14,
            rx: 4,
          }),
        );
        const stTxt = svgEl(doc, "text", {
          x: n.x + n.w - 25,
          y: n.y + n.h - 10,
          "text-anchor": "middle",
        });
        stTxt.textContent = `${steps.done}/${steps.total}`;
        sg.append(stTxt);
        ng.append(sg);
      }

      const health = n.isBlackbox ? null : contextHealth(n.obj);
      const barX = textLeft;
      const barY = n.y + n.h - 11;
      const barW = Math.max(28, n.x + n.w - 48 - barX);
      if (health !== null) {
        ng.append(
          svgEl(doc, "rect", {
            x: barX,
            y: barY,
            width: barW,
            height: 2.2,
            rx: 1.1,
            class: "t-ctx-track",
          }),
        );
        ng.append(
          svgEl(doc, "rect", {
            x: barX,
            y: barY,
            width: Math.max(3, Math.round(barW * health.ratio)),
            height: 2.2,
            rx: 1.1,
            class: `t-ctx-fill is-${health.tier}`,
          }),
        );
        if (health.tier !== "healthy") {
          ng.append(
            svgEl(doc, "circle", {
              cx: barX + barW + 5,
              cy: barY + 1.1,
              r: 2.4,
              class: `t-ctx-health-dot is-${health.tier}`,
            }),
          );
        }
        const sub = svgEl(doc, "text", {
          x: barX,
          y: barY - 4,
          class: `t-node-sub t-node-ctx is-${health.tier}`,
        });
        const tool = signals?.activity?.last_tool;
        const pctLabel = `${health.pct}%`;
        const maxToolChars = Math.max(4, Math.floor((barW - pctLabel.length * 6 - 10) / 6));
        sub.textContent = visible(tool ? `${clip(tool, maxToolChars)} ${pctLabel}` : pctLabel);
        ng.append(sub);
      } else {
        const sub = svgEl(doc, "text", { x: barX, y: barY, class: "t-node-sub" });
        sub.textContent = visible(
          n.isBlackbox
            ? `${SEAT_STATE_TEXT[st] ?? st} · §6.2黑盒`
            : st === "unknown"
              ? String(n.obj["remote_reason"] ?? "离线")
              : (SEAT_STATE_TEXT[st] ?? st),
        );
        ng.append(sub);
      }

      const wt = !n.isBlackbox ? extractWorktreeStatus(n.obj) : null;
      if (wt?.dirty) {
        ng.append(
          svgEl(doc, "circle", {
            cx: n.x + n.w - 11,
            cy: n.y + 11,
            r: 2.8,
            class: "t-wt-dirty-dot",
          }),
        );
      }

      // Right-Edge Port Handle (drag wire to another seat to open pre-wired conditional dispatch!)
      if (!isPerm) {
        const px = n.x + n.w;
        const py = n.y + n.h / 2;
        const port = svgEl(doc, "g", { class: "t-port", "data-port-from": n.name });
        port.append(svgEl(doc, "circle", { cx: px, cy: py, r: 6.5 }));
        port.append(
          svgEl(doc, "path", {
            d: `M ${px - 2.6} ${py} H ${px + 2.6} M ${px} ${py - 2.6} V ${py + 2.6}`,
          }),
        );
        port.addEventListener("mousemove", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(e, `@${n.name} 快捷派发 / 拉线`, "点击直接派发任务，或拖到另一席位建立条件依赖");
        });
        port.addEventListener("mouseleave", hideTip);
        port.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          e.preventDefault();
          hideTip();
          const downX = e.clientX;
          const downY = e.clientY;
          let maxDist = 0;
          ctx.onInteractionChange(true);
          const wire = svgEl(doc, "path", {
            class: "t-draft-wire",
            "marker-end": "url(#arr-indigo)",
            d: `M ${px} ${py} L ${px} ${py}`,
          });
          pillLayer.append(wire);
          /** @type {Element | null} */
          let hoveredEl = null;

          /** @param {PointerEvent} mv */
          const onMove = (mv) => {
            maxDist = Math.max(maxDist, Math.hypot(mv.clientX - downX, mv.clientY - downY));
            const sc = getSvgScale();
            const ptX = (mv.clientX - sc.left) * sc.scaleX;
            const ptY = (mv.clientY - sc.top) * sc.scaleY;
            const mx = (px + ptX) / 2;
            wire.setAttribute("d", `M ${px} ${py} C ${mx} ${py} ${mx} ${ptY} ${ptX} ${ptY}`);
            const hit =
              typeof doc.elementsFromPoint === "function"
                ? (doc
                    .elementsFromPoint(mv.clientX, mv.clientY)
                    .map((elm) => elm.closest(".t-node[data-seat]"))
                    .find((elm) => elm !== null && elm.getAttribute("data-seat") !== n.name) ??
                  null)
                : null;
            if (hoveredEl !== hit) {
              hoveredEl?.classList.remove("is-drop-target");
              hoveredEl = hit;
              hoveredEl?.classList.add("is-drop-target");
            }
          };

          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            window.removeEventListener("pointercancel", onUp);
            wire.remove();
            const toSeat = hoveredEl?.getAttribute("data-seat") ?? null;
            hoveredEl?.classList.remove("is-drop-target");
            ctx.onInteractionChange(false);
            if (toSeat !== null && toSeat !== n.name) {
              const fxSvg = /** @type {SVGElement | null} */ (
                /** @type {unknown} */ (doc.getElementById("canvas-fx-layer"))
              );
              emitTargetRipple(fxSvg, lay, toSeat, "blue");
              ctx.onPortConnect(n.name, toSeat);
            } else if (maxDist <= 6) {
              ctx.onPortClick?.(n.name, port);
            }
          };

          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
          window.addEventListener("pointercancel", onUp);
        });
        ng.append(port);
      }

      if (n.elevated) {
        ng.addEventListener("click", (ev) => {
          if (ev.target instanceof Element && ev.target.closest(".t-port") !== null) return;
          ev.stopPropagation();
          hideTip();
          if (isPerm) ctx.onSelectPermActor(n.name);
          else ctx.onSelectSeat(n.name);
        });
      } else {
        bindDraggable(ng, {
          offsetKey: n.name,
          multiSelectable: true,
          leadBox: n,
          ...(!n.isHub && !n.isForeign ? { seatName: n.name } : {}),
          onClick: (upEv) => {
            hideTip();
            if (isPerm) {
              ctx.onSelectPermActor(n.name);
              return;
            }
            if (upEv.shiftKey) ctx.onToggleNodeSelect(n.name);
            else ctx.onSelectSeat(n.name);
          },
        });
      }

      ng.addEventListener("mouseenter", () => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        setHoverSeatFocus(n.name);
      });
      ng.addEventListener("mousemove", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        if (isPerm && permMatrix !== null) {
          if (ctx.permActor === n.name) {
            showTip(
              e,
              `当前透视主体 · @${n.name}`,
              `可达 ${permMatrix.allowCount} · 拦截 ${permMatrix.denyCount} · 隔离 ${permMatrix.isolatedCount}`,
            );
          } else {
            const rel = permMatrix.outgoing.get(n.name);
            showTip(
              e,
              `@${n.name} · ${rel?.effect === "allow" ? `允许 (${rel.maxDeliver})` : rel?.effect === "deny" ? "显式拦截" : "隔离不可达"}`,
              `${rel?.ruleSource ?? "无直达通道"} · 点击切换 @${n.name} 为权限主体`,
            );
          }
          return;
        }
        const waitTxt = typeof n.obj["waiting_for"] === "string" ? n.obj["waiting_for"] : "";
        const hostTxt = n.isBlackbox ? "黑盒隐藏" : String(n.obj["host"] ?? "claude-code");
        const devTxt = n.isBlackbox ? "设备隐藏 (§6.2)" : (n.device ?? ctx.localDevice);
        const sessTitle = !n.isBlackbox ? seatTitle(n.obj, n.name) : null;
        const headLabel = sessTitle !== null ? `${sessTitle} (@${n.name})` : `@${n.name}`;
        const wtInfo = !n.isBlackbox ? extractWorktreeStatus(n.obj) : null;
        const wtTxt =
          wtInfo !== null
            ? ` · git:${wtInfo.branch}${wtInfo.dirty ? ` (${wtInfo.dirtyCount}改动)` : ""}`
            : "";
        const artInfo = !n.isBlackbox ? extractSeatArtifacts(n.obj) : null;
        const artParts = [];
        if (artInfo !== null) {
          if (artInfo.images > 0) artParts.push(`${artInfo.images}图`);
          if (artInfo.videos > 0) artParts.push(`${artInfo.videos}视频`);
          if (artInfo.htmls > 0) artParts.push(`${artInfo.htmls}原型`);
        }
        const artTxt = artParts.length > 0 ? ` · 产物 ${artParts.join("/")}` : "";
        const stepTxt = steps?.current ? ` · 正在: ${steps.current}` : "";
        showTip(
          e,
          `${headLabel} · ${SEAT_STATE_TEXT[st] ?? st}`,
          waitTxt || `${hostTxt} · ${devTxt}${wtTxt}${artTxt}${stepTxt}`,
        );
      });
      ng.addEventListener("mouseleave", () => {
        setHoverSeatFocus(null);
        hideTip();
      });
      svg.append(ng);
    }

    // Figma-style dashed group selection bounding box + inline floating "打包成组" pill
    if (!isPerm && ctx.selectedNodes.size > 0) {
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      let groupableCnt = 0;
      for (const n of lay.nodes) {
        if (!ctx.selectedNodes.has(n.name)) continue;
        minX = Math.min(minX, n.x);
        minY = Math.min(minY, n.y);
        maxX = Math.max(maxX, n.x + n.w);
        maxY = Math.max(maxY, n.y + n.h);
        if (!n.isHub && n.name !== "router") groupableCnt += 1;
      }
      for (const gh of lay.attentionGhosts) {
        if (!ctx.selectedNodes.has(gh.seat)) continue;
        minX = Math.min(minX, gh.x);
        minY = Math.min(minY, gh.y);
        maxX = Math.max(maxX, gh.x + gh.w);
        maxY = Math.max(maxY, gh.y + gh.h);
        if (gh.seat !== "router") groupableCnt += 1;
      }
      if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
        const pad = 10;
        const bx = minX - pad;
        const by = minY - pad;
        const bw = maxX - minX + pad * 2;
        const bh = maxY - minY + pad * 2;
        const selG = svgEl(doc, "g", { class: "t-sel-group-layer" });
        selG.append(
          svgEl(doc, "rect", {
            x: bx,
            y: by,
            width: bw,
            height: bh,
            rx: 14,
            class: "t-sel-group-box",
          }),
        );
        for (const [hx, hy] of [
          [bx - 3, by - 3],
          [bx + bw - 3, by - 3],
          [bx - 3, by + bh - 3],
          [bx + bw - 3, by + bh - 3],
        ]) {
          selG.append(
            svgEl(doc, "rect", { x: hx, y: hy, width: 6, height: 6, rx: 2, class: "t-sel-handle" }),
          );
        }
        if (groupableCnt > 0 && typeof ctx.onGroupSelected === "function") {
          const labelTxt = groupableCnt > 1 ? `打包成组 (${groupableCnt})` : "归入小组";
          const pillW = groupableCnt > 1 ? 104 : 76;
          const pillH = 22;
          const px = Math.round(bx + bw / 2 - pillW / 2);
          const py = Math.round(by - pillH / 2);
          const ctaG = svgEl(doc, "g", { class: "t-sel-cta" });
          ctaG.append(
            svgEl(doc, "rect", {
              x: px,
              y: py,
              width: pillW,
              height: pillH,
              rx: 11,
              class: "t-sel-cta-bg",
            }),
          );
          appendSvgIcon(doc, ctaG, "folder-plus", px + 9, py + 5, 12, "t-sel-cta-ic");
          const cTxt = svgEl(doc, "text", {
            x: px + 26,
            y: py + 14.8,
            class: "t-sel-cta-lbl",
          });
          cTxt.textContent = labelTxt;
          ctaG.append(cTxt);
          ctaG.addEventListener("pointerdown", (ev) => ev.stopPropagation());
          ctaG.addEventListener("click", (ev) => {
            ev.stopPropagation();
            hideTip();
            ctx.onGroupSelected?.(ctaG);
          });
          selG.append(ctaG);
        }
        svg.append(selG);
      }
    }

    if (snapGuides.length > 0) {
      const sg = svgEl(doc, "g", { class: "t-layer-guides" });
      for (const gl of snapGuides) {
        sg.append(
          svgEl(doc, "line", {
            x1: gl.x1,
            y1: gl.y1,
            x2: gl.x2,
            y2: gl.y2,
            class: "t-snap-guide",
          }),
        );
      }
      svg.append(sg);
    }

    if (focusSeat !== null) {
      setHoverSeatFocus(focusSeat);
    }

    svg.append(pillLayer);
    graphHost.replaceChildren(svg);
    // Keep persistent FX layer dimensions synced to live SVG WITHOUT clearing active FX animations!
    const fxSvg = doc.getElementById("canvas-fx-layer");
    if (fxSvg !== null) {
      fxSvg.setAttribute("viewBox", `0 0 ${lay.width} ${lay.height}`);
      fxSvg.setAttribute("width", String(lay.width));
      fxSvg.setAttribute("height", String(lay.height));
    }
    renderCanvasMiniMap(doc, minimapEl, lay, viewportEl, ctx.getCamera(), ctx.onPanToSvg);
    return lay;
  };

  const lay = mountLiveSvg([]);
  syncAttentionSwimlane(lay);

  // Top header line badges (icon-first!)
  lineBadgesEl.replaceChildren();
  const modeChip = doc.createElement("span");
  modeChip.className = `lb-chip ${lay.mode === "star" ? "is-star" : "is-mesh"}`;
  modeChip.title = lay.mode === "star" ? "星形中心拓扑 (star.hub)" : "无中心网状拓扑 (mesh)";
  modeChip.append(iconEl(doc, lay.mode === "star" ? "hub" : "mesh", { size: 11 }));
  lineBadgesEl.append(modeChip);

  const ownDevCount = new Set(
    seats
      .filter((s) => s["user"] === undefined || s["user"] === ctx.me)
      .map((s) => (typeof s["device_name"] === "string" ? s["device_name"] : ctx.localDevice)),
  ).size;
  if (ownDevCount > 1) {
    const dc = doc.createElement("span");
    dc.className = "lb-chip";
    dc.title = `${ownDevCount} 台设备协同`;
    dc.append(iconEl(doc, "server", { size: 11 }), te(doc, "span", String(ownDevCount)));
    lineBadgesEl.append(dc);
  }
  if (lay.team) {
    const uCount = new Set(seats.map((s) => String(s["user"] ?? ctx.me))).size;
    const uc = doc.createElement("span");
    uc.className = "lb-chip";
    uc.title = `${uCount} 位协作者（跨人隔离 + open 气闸）`;
    uc.append(iconEl(doc, "gate", { size: 11 }), te(doc, "span", String(uCount)));
    lineBadgesEl.append(uc);
  }

  // Canvas floating top-right numeric status pills
  let cWork = 0;
  let cIdle = 0;
  let cBlock = 0;
  let cFail = 0;
  for (const s of seats) {
    const st = stateClass(s["state"]);
    if (st === "working") cWork++;
    else if (st === "idle") cIdle++;
    else if (st === "blocked") cBlock++;
    else if (st === "failed") cFail++;
  }
  metaEl.replaceChildren();
  const addPill = (
    /** @type {string} */ cls,
    /** @type {number} */ n,
    /** @type {string} */ tip,
  ) => {
    if (n <= 0) return;
    const p = doc.createElement("span");
    p.className = "cm-pill";
    p.title = tip;
    const d = doc.createElement("i");
    d.className = `cm-dot ${cls}`;
    p.append(d, te(doc, "span", String(n)));
    metaEl.append(p);
  };
  addPill("working", cWork, `${cWork} 个席位运行中`);
  addPill("idle", cIdle, `${cIdle} 个席位空闲`);
  addPill("blocked", cBlock, `${cBlock} 个席位等待人工`);
  addPill("failed", cFail, `${cFail} 个席位异常失败`);
  addPill("wait", conds.length, `${conds.length} 条条件派发等待前置完成`);
  if (ctx.expandedPools.size > 0 && typeof ctx.onCollapseAllPools === "function") {
    const foldBtn = doc.createElement("button");
    foldBtn.type = "button";
    foldBtn.className = "pool-collapse-pill";
    foldBtn.title = "折叠已展开的席位池";
    foldBtn.textContent = `收起席位池 (${ctx.expandedPools.size}) ×`;
    foldBtn.addEventListener("click", () => ctx.onCollapseAllPools?.());
    metaEl.append(foldBtn);
  }

  // Docked Shared Account Quota Rail
  if (acctPools.length === 0) {
    accountRailEl.hidden = true;
    accountRailEl.replaceChildren();
  } else {
    accountRailEl.hidden = false;
    accountRailEl.replaceChildren();
    const lbl = doc.createElement("span");
    lbl.className = "ar-label";
    lbl.title = "共享账号额度池（悬停或点击高亮共用席位）";
    lbl.append(iconEl(doc, "fuel", { size: 12 }));
    accountRailEl.append(lbl);

    for (const pool of acctPools) {
      const chip = doc.createElement("button");
      chip.type = "button";
      chip.className = [
        "ar-chip",
        pool.level === "at" ? "is-at" : pool.level === "near" ? "is-near" : "",
        ctx.highlightAccount === pool.id ? "is-active" : "",
      ]
        .filter(Boolean)
        .join(" ");
      chip.title = `${pool.label} · 共用席位: ${pool.seats.join(", ")}（点击锁定高亮）`;
      const meter = doc.createElement("span");
      meter.className = "ar-meter";
      const fill = doc.createElement("i");
      fill.style.width = `${pool.usedPct}%`;
      meter.append(fill);
      const shortLbl = pool.label.replace(/^~\/\.?/, "").replace(/^gemini\//, "");
      chip.append(
        iconEl(doc, hostIconName(pool.host), { size: 12 }),
        te(doc, "span", shortLbl),
        meter,
        te(doc, "span", `×${pool.seats.length}`, { className: "ar-cnt" }),
      );
      chip.addEventListener("mouseenter", () => ctx.onHoverAccount(pool.id));
      chip.addEventListener("mouseleave", () => ctx.onHoverAccount(null));
      chip.addEventListener("click", () => ctx.onClickAccount(pool.id));
      accountRailEl.append(chip);
    }
  }
  const doneSig = graphHost.dataset["pendingSig"];
  if (doneSig !== undefined && doneSig !== "") {
    TERRITORY_RENDER_CACHE.set(graphHost, { sig: doneSig, lay });
  }
  return lay;
}

/**
 * Unified Spatial Multi-Line Orbital Cosmos (`#cosmos-stage`):
 * Replaces flat mini-flowchart Grid cards with Living Orbital Radar Islands floating in one
 * shared cosmos, tethered down to your Shared Physical Machines & Owned Account Quota Pools!
 *
 * @param {{
 *   doc: Document,
 *   stageEl: HTMLElement,
 *   viewportEl: HTMLElement,
 *   tooltipEl: HTMLElement,
 *   currentLine: string | null,
 *   islands: {
 *     line: string, displayName?: string, color?: string,
 *     squads?: { id: string, name: string, color: string }[],
 *     mode: "star" | "mesh", team: boolean, hubName: string | null,
 *     seats: Record<string, unknown>[], blockedCount: number, workingCount: number, waitCount: number,
 *     doneTasks: number, totalTasks: number,
 *   }[],
 *   resources: { devices: import("./threads.js").SharedResourceNode[], quotas: import("./threads.js").SharedResourceNode[] },
 *   offsets: Map<string, { dx: number, dy: number }>,
 *   focusKey: string | null,
 *   animateEnter?: boolean,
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
  if (ctx.islands.length === 0) {
    stageEl.replaceChildren(
      te(doc, "p", "正在汇聚各 Line 实时星环与共享算力…", { className: "hint" }),
    );
    return;
  }

  /** @param {string} st */
  const dotColor = (st) =>
    st === "working"
      ? "#0ea5e9"
      : st === "blocked"
        ? "#f5b82e"
        : st === "failed"
          ? "#ef4444"
          : st === "idle"
            ? "#10b981"
            : "#94a3b8";

  /** @type {Record<string, { main: string, ringB: string, tint: string, aura: string, pod: string }>} */
  const ISLAND_HUES = {
    sky: {
      main: "#0ea5e9",
      ringB: "#f5b82e",
      tint: "#eef8ff",
      aura: "rgba(56, 189, 248, 0.24)",
      pod: "rgba(14, 165, 233, 0.12)",
    },
    gold: {
      main: "#eab308",
      ringB: "#38bdf8",
      tint: "#fffbeb",
      aura: "rgba(245, 184, 46, 0.26)",
      pod: "rgba(245, 184, 46, 0.14)",
    },
    emerald: {
      main: "#10b981",
      ringB: "#38bdf8",
      tint: "#ecfdf5",
      aura: "rgba(16, 185, 129, 0.22)",
      pod: "rgba(16, 185, 129, 0.12)",
    },
    violet: {
      main: "#8b5cf6",
      ringB: "#38bdf8",
      tint: "#f5f3ff",
      aura: "rgba(139, 92, 246, 0.20)",
      pod: "rgba(139, 92, 246, 0.12)",
    },
    coral: {
      main: "#f97316",
      ringB: "#f5b82e",
      tint: "#fff7ed",
      aura: "rgba(249, 115, 22, 0.22)",
      pod: "rgba(249, 115, 22, 0.12)",
    },
    slate: {
      main: "#64748b",
      ringB: "#38bdf8",
      tint: "#f8fafc",
      aura: "rgba(148, 163, 184, 0.20)",
      pod: "rgba(100, 116, 139, 0.11)",
    },
  };
  const hueOf = (/** @type {string | undefined} */ c) =>
    ISLAND_HUES[c ?? "sky"] ?? ISLAND_HUES["sky"];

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
    tooltipEl.style.left = `${Math.round(x)}px`;
    tooltipEl.style.top = `${Math.round(y)}px`;
  };
  const hideTip = () => {
    tooltipEl.hidden = true;
  };

  let localFocus = ctx.focusKey;

  const mountCosmos = () => {
    const vpW = Math.max(960, Math.round(viewportEl.clientWidth - 28));
    const lay = constellationLayout({
      width: vpW,
      islands: ctx.islands,
      devices: ctx.resources.devices,
      quotas: ctx.resources.quotas,
      offsets: ctx.offsets,
      showAddGhost: typeof ctx.onCreateProject === "function",
    });

    const svg = svgEl(doc, "svg", {
      viewBox: `0 0 ${lay.width} ${lay.height}`,
      role: "img",
      "aria-label": "batolin 全线星环宇宙与共享算力底座",
    });

    // Luminous Porcelain-Glass Star-Island Material Definitions (pure SVG gradients, 100% CSP safe)
    const cDefs = svgEl(doc, "defs", {});
    for (const [hueKey, h] of Object.entries(ISLAND_HUES)) {
      const glassGrad = svgEl(doc, "radialGradient", {
        id: `c-glass-${hueKey}`,
        cx: "34%",
        cy: "28%",
        r: "72%",
      });
      glassGrad.append(
        svgEl(doc, "stop", { offset: "0%", "stop-color": "#ffffff", "stop-opacity": "0.98" }),
        svgEl(doc, "stop", { offset: "64%", "stop-color": "#ffffff", "stop-opacity": "0.90" }),
        svgEl(doc, "stop", { offset: "100%", "stop-color": h.tint, "stop-opacity": "0.95" }),
      );
      cDefs.append(glassGrad);

      const haloGrad = svgEl(doc, "radialGradient", {
        id: `c-halo-${hueKey}`,
        cx: "50%",
        cy: "50%",
        r: "50%",
      });
      haloGrad.append(
        svgEl(doc, "stop", { offset: "38%", "stop-color": h.main, "stop-opacity": "0.18" }),
        svgEl(doc, "stop", { offset: "78%", "stop-color": h.main, "stop-opacity": "0.06" }),
        svgEl(doc, "stop", { offset: "100%", "stop-color": h.main, "stop-opacity": "0" }),
      );
      cDefs.append(haloGrad);

      const ringGrad = svgEl(doc, "linearGradient", {
        id: `c-ring-${hueKey}`,
        x1: "0%",
        y1: "0%",
        x2: "100%",
        y2: "100%",
      });
      ringGrad.append(
        svgEl(doc, "stop", { offset: "0%", "stop-color": h.main, "stop-opacity": "0.62" }),
        svgEl(doc, "stop", { offset: "55%", "stop-color": h.ringB, "stop-opacity": "0.48" }),
        svgEl(doc, "stop", { offset: "100%", "stop-color": h.main, "stop-opacity": "0.18" }),
      );
      cDefs.append(ringGrad);
    }
    const badHalo = svgEl(doc, "radialGradient", {
      id: "c-halo-bad",
      cx: "50%",
      cy: "50%",
      r: "50%",
    });
    badHalo.append(
      svgEl(doc, "stop", { offset: "38%", "stop-color": "#ef4444", "stop-opacity": "0.22" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": "#ef4444", "stop-opacity": "0" }),
    );
    cDefs.append(badHalo);
    svg.append(cDefs);

    /** @type {{ el: SVGElement, line: string, resourceId: string }[]} */
    const tetherEls = [];
    /** @type {{ el: SVGElement, id: string }[]} */
    const resEls = [];
    /** @type {{ el: SVGElement, line: string }[]} */
    const islandEls = [];

    /** Updates cross-line contention spotlight classes instantly in-place (zero DOM rebuild!). */
    const applySpotlight = (/** @type {string | null} */ fk) => {
      localFocus = fk;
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
          for (const t of lay.tethers) if (t.line === ln) hiResources.add(t.resourceId);
        } else {
          hiResources.add(fk);
          for (const t of lay.tethers) if (t.resourceId === fk) hiLines.add(t.line);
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
      for (const item of islandEls) {
        const isHi = hiLines?.has(item.line) ?? false;
        item.el.classList.toggle("is-hi", isHi);
        item.el.classList.toggle("is-dim", hiLines !== null && !isHi);
      }
    };

    // 1. Resource Tether Arcs (Line Islands -> Shared Physical Machines & Owned Account Quotas)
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
      tetherEls.push({ el: pathEl, line: t.line, resourceId: t.resourceId });
    }
    svg.append(tetherLayer);

    // 2. Spine Section Labels positioned cleanly BELOW resource cards (concise to never collide!)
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
      dl.textContent = "共享设备底座";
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
      ql.textContent = "跨线共享额度池";
      svg.append(ql);
    }

    // 3. Shared Physical Machine & Account Quota Nodes along the lower spine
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

      const sub = svgEl(doc, "text", { x: res.x + 27, y: res.y + 35, class: "c-res-sub" });
      sub.textContent =
        res.kind === "device"
          ? `${res.lines.length} 条线共用 · ${res.sub}`
          : `${res.sub} · ${res.lines.length} 条线共享`;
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

      const lineDesc = res.lines.map((l) => `${l.line}(${l.seats}席)`).join(" · ");
      const tipTitle =
        res.kind === "quota" && res.level === "at"
          ? `${res.label} · ${res.sub} 配额满载`
          : `${res.label} (${res.sub})`;
      rg.addEventListener("mouseenter", (e) => {
        applySpotlight(res.id);
        ctx.onFocusChange(res.id);
        showTipAt(e, tipTitle, `跨线绑定：${lineDesc}`);
      });
      rg.addEventListener("mousemove", (e) => {
        showTipAt(e, tipTitle, `跨线绑定：${lineDesc}`);
      });
      rg.addEventListener("mouseleave", () => {
        hideTip();
        applySpotlight(null);
        ctx.onFocusChange(null);
      });
      resEls.push({ el: rg, id: res.id });
      svg.append(rg);
    }

    // 4. Living Luminous Star Islands (Tilted Planetary Ring + Porcelain Glass Sphere + Squad Micro-Constellations!)
    lay.islands.forEach((isl, islIdx) => {
      const isCur = isl.line === ctx.currentLine;
      const hasFail = isl.seats.some((s) => stateClass(s["state"]) === "failed");
      const hueKey = isl.color && ISLAND_HUES[isl.color] !== undefined ? isl.color : "sky";
      const hue = hueOf(hueKey);
      const ig = svgEl(doc, "g", {
        class: [
          "c-island",
          isCur ? "is-current" : "",
          isl.blockedCount > 0 ? "has-needs" : "",
          isl.workingCount > 0 ? "is-alive" : "",
          ctx.animateEnter ? "is-entering" : "",
        ]
          .filter(Boolean)
          .join(" "),
        "data-const-line": isl.line,
      });
      if (ctx.animateEnter) {
        ig.style.setProperty("--stagger", `${islIdx * 36}ms`);
      }

      const auraGradId = hasFail
        ? "c-halo-bad"
        : isl.blockedCount > 0
          ? "c-halo-gold"
          : `c-halo-${hueKey}`;
      ig.append(
        svgEl(doc, "circle", {
          cx: isl.cx,
          cy: isl.cy,
          r: isl.r + 22,
          fill: `url(#${auraGradId})`,
          class: "c-isl-bloom",
        }),
      );

      // Back half of tilted elliptical planetary ring (sweeps BEHIND the glass island)
      const ringRx = isl.r + 18;
      const ringRy = Math.round(isl.r * 0.34);
      const ringRot = `rotate(-16 ${isl.cx} ${isl.cy})`;
      ig.append(
        svgEl(doc, "path", {
          d: `M ${isl.cx - ringRx} ${isl.cy} A ${ringRx} ${ringRy} 0 0 1 ${isl.cx + ringRx} ${isl.cy}`,
          transform: ringRot,
          fill: "none",
          stroke: `url(#c-ring-${hueKey})`,
          "stroke-width": 1.6,
          "stroke-dasharray": isl.seats.length === 0 ? "3 4" : "",
          class: "c-isl-ring-back",
        }),
      );

      // Levitated translucent porcelain-glass island sphere + crisp top-left glass specular crescent
      ig.append(
        svgEl(doc, "circle", {
          cx: isl.cx,
          cy: isl.cy,
          r: isl.r,
          fill: `url(#c-glass-${hueKey})`,
          class: "c-isl-aura",
        }),
      );
      ig.append(
        svgEl(doc, "path", {
          d: `M ${isl.cx - isl.r * 0.64} ${isl.cy - isl.r * 0.32} A ${isl.r * 0.72} ${isl.r * 0.72} 0 0 1 ${isl.cx + isl.r * 0.14} ${isl.cy - isl.r * 0.72}`,
          fill: "none",
          stroke: "rgba(255,255,255,0.92)",
          "stroke-width": 2.4,
          "stroke-linecap": "round",
          class: "c-isl-specular",
        }),
      );

      ig.append(
        svgEl(doc, "circle", {
          cx: isl.cx,
          cy: isl.cy,
          r: Math.round(isl.r * 0.64),
          class: "c-isl-inner-orbit",
        }),
      );
      ig.append(
        svgEl(doc, "circle", {
          cx: isl.cx,
          cy: isl.cy,
          r: Math.round(isl.r * 0.36),
          class: "c-isl-inner-orbit is-soft",
        }),
      );

      const progR = isl.r - 5;
      const circ = 2 * Math.PI * progR;
      const ratio =
        isl.totalTasks > 0
          ? Math.max(0.14, Math.min(1, isl.doneTasks / isl.totalTasks))
          : isl.workingCount > 0
            ? 0.42
            : 0.16;
      ig.append(svgEl(doc, "circle", { cx: isl.cx, cy: isl.cy, r: progR, class: "c-isl-track" }));
      ig.append(
        svgEl(doc, "circle", {
          cx: isl.cx,
          cy: isl.cy,
          r: progR,
          class: "c-isl-prog",
          stroke: isl.blockedCount > 0 ? "#f5b82e" : hue.main,
          "stroke-dasharray": `${(circ * ratio).toFixed(1)} ${circ.toFixed(1)}`,
          transform: `rotate(-90 ${isl.cx} ${isl.cy})`,
        }),
      );

      const nonHub = isl.seats.filter((s) => String(s["seat"]) !== isl.hubName);
      const islSquads = Array.isArray(isl.squads) ? isl.squads : [];
      const squadCount = islSquads.length;

      if (isl.team) {
        ig.append(
          svgEl(doc, "path", {
            d: `M ${isl.cx + 12} ${isl.cy - 40} Q ${isl.cx + 26} ${isl.cy} ${isl.cx + 12} ${isl.cy + 40}`,
            fill: "none",
            stroke: "rgba(227,164,41,0.7)",
            "stroke-width": 1.3,
            "stroke-dasharray": "3 3",
          }),
        );
      }

      if (squadCount > 0 && nonHub.length > 0) {
        /** @type {{ id: string, color: string, members: Record<string, unknown>[] }[]} */
        const clusters = islSquads.map((sq) => ({
          id: sq.id,
          color: sq.color,
          members: nonHub.filter((s) => seatGroup(s)?.id === sq.id),
        }));
        const ungrouped = nonHub.filter((s) => {
          const g = seatGroup(s);
          return g === null || !islSquads.some((sq) => sq.id === g.id);
        });
        if (ungrouped.length > 0) {
          clusters.push({ id: "__ungrouped__", color: "slate", members: ungrouped });
        }
        const activeClusters = clusters
          .filter((c) => c.members.length > 0 || c.id !== "__ungrouped__")
          .slice(0, 6);
        activeClusters.forEach((cl, ci) => {
          const baseA = (ci / Math.max(1, activeClusters.length)) * Math.PI * 2 - Math.PI / 2;
          const clR = activeClusters.length <= 2 ? 32 : 37;
          const ccx = isl.cx + Math.cos(baseA) * clR;
          const ccy = isl.cy + Math.sin(baseA) * clR;
          const clHue = hueOf(cl.color);
          const ctrlA = baseA + 0.28;
          const midX = isl.cx + Math.cos(ctrlA) * (clR * 0.56);
          const midY = isl.cy + Math.sin(ctrlA) * (clR * 0.56);
          ig.append(
            svgEl(doc, "path", {
              d: `M ${isl.cx} ${isl.cy} Q ${midX.toFixed(1)} ${midY.toFixed(1)} ${ccx.toFixed(1)} ${ccy.toFixed(1)}`,
              fill: "none",
              stroke: clHue.main,
              "stroke-opacity": 0.28,
              "stroke-width": 1.1,
            }),
          );
          const podR = cl.members.length >= 4 ? 16 : 13;
          ig.append(
            svgEl(doc, "circle", {
              cx: ccx,
              cy: ccy,
              r: podR,
              fill: clHue.pod,
              stroke: clHue.main,
              "stroke-opacity": 0.34,
              "stroke-width": 0.9,
            }),
          );
          const shown = cl.members.slice(0, 6);
          if (shown.length === 0) {
            ig.append(
              svgEl(doc, "circle", { cx: ccx, cy: ccy, r: 2.5, fill: clHue.main, opacity: 0.55 }),
            );
          } else {
            shown.forEach((m, mi) => {
              const ma = (mi / Math.max(1, shown.length)) * Math.PI * 2 - Math.PI / 2;
              const mr = shown.length === 1 ? 0 : shown.length <= 3 ? 5.5 : 7.5;
              const mx = ccx + Math.cos(ma) * mr;
              const my = ccy + Math.sin(ma) * mr;
              const st = stateClass(m["state"]);
              if (st === "blocked" || st === "failed") {
                ig.append(
                  svgEl(doc, "circle", {
                    cx: mx,
                    cy: my,
                    r: 5.5,
                    fill: "none",
                    stroke: dotColor(st),
                    "stroke-width": 1.1,
                  }),
                );
              }
              ig.append(svgEl(doc, "circle", { cx: mx, cy: my, r: 3.1, fill: dotColor(st) }));
            });
          }
        });
      } else if (nonHub.length > 0) {
        const activeList = nonHub
          .filter((s) => {
            const st = stateClass(s["state"]);
            return st === "working" || st === "blocked" || st === "failed";
          })
          .slice(0, 6);
        const idleList = nonHub.filter((s) => !activeList.includes(s)).slice(0, 10);
        const drawOrbitDots = (
          /** @type {Record<string, unknown>[]} */ list,
          /** @type {number} */ orbR,
          /** @type {number} */ startAng,
        ) => {
          list.forEach((s, i) => {
            const a = startAng + (i / Math.max(1, list.length)) * Math.PI * 2;
            const ox = isl.cx + Math.cos(a) * orbR;
            const oy = isl.cy + Math.sin(a) * orbR;
            const st = stateClass(s["state"]);
            const ctrlA = a + 0.25;
            const mx = isl.cx + Math.cos(ctrlA) * (orbR * 0.55);
            const my = isl.cy + Math.sin(ctrlA) * (orbR * 0.55);
            ig.append(
              svgEl(doc, "path", {
                d: `M ${isl.cx} ${isl.cy} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ox.toFixed(1)} ${oy.toFixed(1)}`,
                fill: "none",
                stroke:
                  st === "working"
                    ? "rgba(14,165,233,0.34)"
                    : st === "blocked"
                      ? "rgba(245,184,46,0.44)"
                      : "rgba(96,126,162,0.14)",
                "stroke-width": st === "working" || st === "blocked" ? 1.15 : 0.9,
              }),
            );
            if (st === "blocked" || st === "failed") {
              ig.append(
                svgEl(doc, "circle", {
                  cx: ox,
                  cy: oy,
                  r: 7.2,
                  fill: "none",
                  stroke: dotColor(st),
                  "stroke-width": 1.3,
                }),
              );
            } else if (st === "working") {
              ig.append(
                svgEl(doc, "circle", {
                  cx: ox,
                  cy: oy,
                  r: 7,
                  fill: "rgba(14,165,233,0.16)",
                  class: "c-sat-pulse",
                }),
              );
            }
            ig.append(
              svgEl(doc, "circle", {
                cx: ox,
                cy: oy,
                r: st === "idle" ? 3.8 : 4.4,
                fill: dotColor(st),
              }),
            );
          });
        };
        if (activeList.length > 0 && idleList.length > 0) {
          drawOrbitDots(activeList, 25, -Math.PI / 2);
          drawOrbitDots(idleList, 44, -Math.PI / 2 + 0.3);
        } else {
          drawOrbitDots(activeList.length > 0 ? activeList : idleList, 36, -Math.PI / 2);
        }
      }

      if (isl.mode === "star") {
        ig.append(
          svgEl(doc, "polygon", {
            points: octagonPoints(isl.cx - 10, isl.cy - 10, 20, 20, 5.5),
            fill: "#ffffff",
            stroke: hue.main,
            "stroke-width": 1.5,
          }),
        );
        ig.append(svgEl(doc, "circle", { cx: isl.cx, cy: isl.cy, r: 3.5, fill: "#f5b82e" }));
      } else {
        ig.append(
          svgEl(doc, "polygon", {
            points: `${isl.cx},${isl.cy - 8} ${isl.cx + 2.4},${isl.cy - 2.4} ${isl.cx + 8},${isl.cy} ${isl.cx + 2.4},${isl.cy + 2.4} ${isl.cx},${isl.cy + 8} ${isl.cx - 2.4},${isl.cy + 2.4} ${isl.cx - 8},${isl.cy} ${isl.cx - 2.4},${isl.cy - 2.4}`,
            fill: hue.main,
            opacity: isl.seats.length === 0 ? 0.5 : 0.85,
          }),
        );
      }

      // Front half of tilted planetary ring sweeping IN FRONT of lower glass hemisphere!
      ig.append(
        svgEl(doc, "path", {
          d: `M ${isl.cx + ringRx} ${isl.cy} A ${ringRx} ${ringRy} 0 0 1 ${isl.cx - ringRx} ${isl.cy}`,
          transform: ringRot,
          fill: "none",
          stroke: `url(#c-ring-${hueKey})`,
          "stroke-width": 2.1,
          "stroke-linecap": "round",
          "stroke-dasharray": isl.seats.length === 0 ? "3 4" : "",
          class: "c-isl-ring-front",
        }),
      );

      if (isl.blockedCount > 0) {
        const bg = svgEl(doc, "g", { class: `c-isl-badge${hasFail ? " is-bad" : ""}` });
        const bx = isl.cx + isl.r - 20;
        const by = isl.cy - isl.r + 4;
        bg.append(svgEl(doc, "rect", { x: bx - 18, y: by - 9, width: 44, height: 18, rx: 6 }));
        const bt = svgEl(doc, "text", { x: bx + 4, y: by + 3.5, "text-anchor": "middle" });
        bt.textContent = `${isl.blockedCount} 待决`;
        bg.append(bt);
        ig.append(bg);
      }

      const displayLabel = isl.displayName && isl.displayName !== "" ? isl.displayName : isl.line;
      const nameTxt = svgEl(doc, "text", {
        x: isl.cx,
        y: isl.cy + isl.r + 21,
        "text-anchor": "middle",
        class: "c-isl-name",
      });
      nameTxt.textContent = visible(clip(displayLabel, 18));
      ig.append(nameTxt);

      const metaBits = [`${isl.seats.length}席`];
      if (squadCount > 0) metaBits.push(`${squadCount}组`);
      if (isl.workingCount > 0) metaBits.push(`${isl.workingCount}忙`);
      if (isl.waitCount > 0) metaBits.push(`${isl.waitCount}等`);
      const metaTxt = svgEl(doc, "text", {
        x: isl.cx,
        y: isl.cy + isl.r + 35,
        "text-anchor": "middle",
        class: "c-isl-meta",
      });
      metaTxt.textContent = metaBits.join(" · ");
      ig.append(metaTxt);

      const canEditProj = typeof ctx.onEditProject === "function";
      const qx = canEditProj ? isl.cx - 32 : isl.cx - 21;
      const qBtn = svgEl(doc, "g", { class: "c-isl-quick cc-quick-btn" });
      qBtn.append(
        svgEl(doc, "rect", {
          x: qx,
          y: isl.cy + isl.r + 42,
          width: 42,
          height: 18,
          rx: 6,
        }),
      );
      const qt = svgEl(doc, "text", {
        x: qx + 21,
        y: isl.cy + isl.r + 54,
        "text-anchor": "middle",
      });
      qt.textContent = "直派";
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
      ig.append(qBtn);

      if (canEditProj) {
        const eBtn = svgEl(doc, "g", { class: "c-isl-quick c-isl-edit" });
        eBtn.append(
          svgEl(doc, "rect", {
            x: qx + 46,
            y: isl.cy + isl.r + 42,
            width: 22,
            height: 18,
            rx: 6,
          }),
        );
        appendSvgIcon(doc, eBtn, "edit", qx + 51.5, isl.cy + isl.r + 45.5, 11, "c-isl-edit-ic");
        eBtn.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          e.preventDefault();
        });
        eBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onEditProject?.(isl.line);
        });
        ig.append(eBtn);
      }

      ig.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        const target = /** @type {Element | null} */ (e.target);
        if (target !== null && target.closest(".c-isl-quick") !== null) return;
        e.stopPropagation();
        e.preventDefault();
        const startX = e.clientX;
        const startY = e.clientY;
        const r = svg.getBoundingClientRect();
        const sx = r.width > 0 ? lay.width / r.width : 1;
        const sy = r.height > 0 ? lay.height / r.height : 1;
        const key = `island:${isl.line}`;
        const base = ctx.offsets.get(key) ?? { dx: 0, dy: 0 };
        let dragged = false;
        let rafId = 0;

        /** @param {PointerEvent} mv */
        const onMove = (mv) => {
          if (!dragged && Math.hypot(mv.clientX - startX, mv.clientY - startY) < 5) return;
          dragged = true;
          hideTip();
          ctx.offsets.set(key, {
            dx: Math.round(base.dx + (mv.clientX - startX) * sx),
            dy: Math.round(base.dy + (mv.clientY - startY) * sy),
          });
          if (rafId === 0) {
            rafId = requestAnimationFrame(() => {
              rafId = 0;
              mountCosmos();
            });
          }
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          if (rafId !== 0) cancelAnimationFrame(rafId);
          if (!dragged) {
            hideTip();
            const ib = ig.getBoundingClientRect();
            ctx.onSelectLine(isl.line, {
              cx: ib.left + ib.width / 2,
              cy: ib.top + ib.height / 2,
            });
          }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      });

      const islTipTitle = `${displayLabel}${displayLabel !== isl.line ? ` (${isl.line})` : ""} · ${isl.mode}${isl.team ? " · 跨人" : ""}`;
      const islTipSub = `${isl.seats.length} 席${squadCount > 0 ? ` · ${squadCount} 个小团队` : ""} · ${isl.workingCount} 运行 · ${isl.blockedCount} 待决。点击潜入画布，按住可拖动星岛。`;
      ig.addEventListener("mouseenter", (e) => {
        applySpotlight(`line:${isl.line}`);
        ctx.onFocusChange(`line:${isl.line}`);
        showTipAt(e, islTipTitle, islTipSub);
      });
      ig.addEventListener("mousemove", (e) => showTipAt(e, islTipTitle, islTipSub));
      ig.addEventListener("mouseleave", () => {
        hideTip();
        applySpotlight(null);
        ctx.onFocusChange(null);
      });
      islandEls.push({ el: ig, line: isl.line });
      svg.append(ig);
    });

    // 5. Floating "+ 新建项目" Translucent Ghost Star Island
    if (lay.addGhost !== null && typeof ctx.onCreateProject === "function") {
      const gh = lay.addGhost;
      const gg = svgEl(doc, "g", { class: "c-island c-ghost-island", "data-cosmos-add": "1" });
      const grx = gh.r + 15;
      const gry = Math.round(gh.r * 0.34);
      gg.append(
        svgEl(doc, "ellipse", {
          cx: gh.cx,
          cy: gh.cy,
          rx: grx,
          ry: gry,
          transform: `rotate(-16 ${gh.cx} ${gh.cy})`,
          class: "c-ghost-ring",
        }),
      );
      gg.append(svgEl(doc, "circle", { cx: gh.cx, cy: gh.cy, r: gh.r, class: "c-ghost-orb" }));
      appendSvgIcon(doc, gg, "plus", gh.cx - 10, gh.cy - 10, 20, "c-ghost-ic");
      const gl = svgEl(doc, "text", {
        x: gh.cx,
        y: gh.cy + gh.r + 22,
        "text-anchor": "middle",
        class: "c-isl-name c-ghost-lbl",
      });
      gl.textContent = "新建项目";
      const gs = svgEl(doc, "text", {
        x: gh.cx,
        y: gh.cy + gh.r + 36,
        "text-anchor": "middle",
        class: "c-isl-meta",
      });
      gs.textContent = "独立星岛 · 可建小团队";
      gg.append(gl, gs);
      gg.addEventListener("click", (ev) => {
        ev.stopPropagation();
        hideTip();
        ctx.onCreateProject?.();
      });
      gg.addEventListener("mouseenter", (e) =>
        showTipAt(e, "新建大项目（星岛）", "创建独立项目空间，支持内部建小团队并归类现有 IDE 会话"),
      );
      gg.addEventListener("mouseleave", hideTip);
      svg.append(gg);
    }

    stageEl.replaceChildren(svg);
    applySpotlight(localFocus);
  };

  mountCosmos();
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
 *   filter: "all" | "needs" | "wait" | "mine",
 *   highlightedThread: string | null,
 *   selectedSeat: string | null,
 *   constellationMode: boolean,
 *   multiLineRows?: {
 *     line: string,
 *     summary: import("./threads.js").TaskTreeSummary,
 *     threads: Map<string, import("./threads.js").Thread>,
 *     objects: Map<string, Record<string, unknown>>,
 *   }[],
 *   onFilterChange: (f: "all" | "needs" | "wait" | "mine") => void,
 *   onHighlightThread: (rootId: string | null) => void,
 *   onHoverThread?: (rootId: string | null) => void,
 *   onOpenThread: (threadId: string) => void,
 *   onInspectSeat: (seat: string) => void,
 *   onReleaseCond: (condId: string, triggerEl?: Element | null) => void,
 *   onRequestCascade: (rootId: string) => void,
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
    const conds = conditionalTasks(ctx.messages.values(), ctx.threads);
    const allRoots = [...ctx.threads.values()].filter((t) => t.parent === null).sort(threadOrder);
    entries = allRoots
      .map((r) => taskTreeSummary(r.id, ctx.threads, ctx.objects, conds))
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
  const countWait = entries.filter((e) => e.summary.pendingConds.length > 0).length;
  const countMine = entries.filter((e) =>
    isThreadRelevantToMe(e.summary.root, e.threads, ctx.me),
  ).length;

  /** @type {const} */
  const filterDefs = [
    {
      key: /** @type {const} */ ("all"),
      icon: "layers",
      label: isMulti ? "全线" : "全部",
      count: entries.length,
    },
    { key: /** @type {const} */ ("needs"), icon: "alert", label: "卡点", count: countNeeds },
    { key: /** @type {const} */ ("wait"), icon: "hourglass", label: "待解锁", count: countWait },
    { key: /** @type {const} */ ("mine"), icon: "person", label: "与我", count: countMine },
  ];

  keyedList(
    filtersEl,
    filterDefs,
    (d) => d.key,
    (d) => {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "tl-fbtn";
      b.title = `${d.label} (${d.count})`;
      b.setAttribute("aria-label", d.label);
      b.append(
        iconEl(doc, d.icon, { size: 11 }),
        te(doc, "span", String(d.count), { className: "tl-fcnt" }),
      );
      b.addEventListener("click", () => ctx.onFilterChange(d.key));
      return b;
    },
    (node, d) => {
      node.className = `tl-fbtn${ctx.filter === d.key ? " is-on" : ""}`;
      node.title = `${d.label} (${d.count})`;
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
    covEl.title = `当前仅见经本机 (${cov.localDevice}) 的消息记录；远端设备 (${cov.remoteDevices.join(", ")}) 需跨机同步。`;
  }

  const filtered = entries.filter((e) => {
    const s = e.summary;
    if (ctx.filter === "needs") return s.root.status === "needs_you" || s.blockedSeats.length > 0;
    if (ctx.filter === "wait") return s.pendingConds.length > 0;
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
    addKbd("G", "返回当前 Line");
    addKbd("⌘K", "跨 Line 派发");
  } else if (ctx.highlightedThread !== null) {
    addKbd("Esc", "清除联动筛选");
  } else {
    addKbd("P", "权限透镜");
    addKbd("G", "全线星环");
    addKbd("⌘K", "跨 Line 派发");
  }
  hintEl.append(hintsWrap);

  if (filtered.length === 0) {
    bodyEl.replaceChildren(te(doc, "div", "当前筛选下无任务轨迹", { className: "tl-empty" }));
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
        aic.title = `外部锚点: ${s.anchorSource}`;
        aic.append(iconEl(doc, "source", { size: 12 }));
        meta.append(aic);
      }
      const ttl = te(doc, "span", s.root.title, { className: "tl-title" });
      ttl.title = visible(s.root.title);
      meta.append(ttl);

      if (s.totalChildren > 0 || s.pendingConds.length > 0) {
        const rp = doc.createElement("span");
        rp.className = `tl-rollup${s.blockedSeats.length > 0 ? " has-block" : s.pendingConds.length > 0 ? " has-wait" : ""}`;
        rp.textContent =
          s.blockedSeats.length > 0
            ? `${s.doneChildren}/${s.totalChildren} !`
            : s.pendingConds.length > 0
              ? `${s.doneChildren}/${s.totalChildren} ⏳`
              : `${s.doneChildren}/${s.totalChildren}`;
        rp.title = `子任务完成 ${s.doneChildren}/${s.totalChildren}${s.blockedSeats.length > 0 ? ` · 阻塞: ${s.blockedSeats.join(", ")}` : ""}`;
        meta.append(rp);
      }

      if (!isMulti) {
        const acts = doc.createElement("div");
        acts.className = "tl-row-acts";
        if (s.root.status !== "done") {
          const cancelBtn = doc.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.className = "ic-btn sm danger";
          cancelBtn.title = "级联撤回 / 停止此任务子树";
          cancelBtn.append(iconEl(doc, "stop-tree", { size: 12 }));
          cancelBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            ctx.onRequestCascade(s.root.id);
          });
          const closeBtn = doc.createElement("button");
          closeBtn.type = "button";
          closeBtn.className = "ic-btn sm";
          closeBtn.title = "本机标记结束";
          closeBtn.append(iconEl(doc, "check", { size: 12 }));
          closeBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            ctx.onCloseThread(s.root.id);
          });
          acts.append(cancelBtn, closeBtn);
        }
        const openBtn = doc.createElement("button");
        openBtn.type = "button";
        openBtn.className = "ic-btn sm";
        openBtn.title = "进入完整对话";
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
          line.className = `tl-connector${ev.isConditional ? " is-cond" : ""}`;
          track.append(line);
        }
        const chip = doc.createElement("span");
        chip.className = `tl-node is-${ev.status}`;
        const evIcon =
          ev.status === "cond"
            ? "hourglass"
            : ev.status === "done"
              ? "check"
              : ev.status === "blocked"
                ? "alert"
                : ev.status === "working"
                  ? "pulse"
                  : "threads";
        chip.append(iconEl(doc, evIcon, { size: 11 }), te(doc, "span", `@${ev.label}`));
        chip.title = `@${ev.seat} · ${clock(ev.ts)}`;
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
        if (!isMulti && ev.isConditional && ev.condId !== null) {
          const rBtn = doc.createElement("button");
          rBtn.type = "button";
          rBtn.className = "tl-release-btn";
          rBtn.title = "跳过前置等待，立即放行投递";
          rBtn.append(iconEl(doc, "play", { size: 9 }), te(doc, "span", "放行"));
          const cid = ev.condId;
          rBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            ctx.onReleaseCond(cid, rBtn);
          });
          chip.append(rBtn);
        }
        track.append(chip);
      }
      track.append(te(doc, "span", clock(s.root.updated), { className: "tl-time" }));
    },
  );
}
