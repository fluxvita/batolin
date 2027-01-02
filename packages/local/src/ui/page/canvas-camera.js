// Board canvas ambient grid, pan/zoom camera controller, and minimap.

import { prefersReducedMotion, svgEl } from "./canvas-shared.js";
import { stateClass } from "./graph.js";

/**
 * Renders the board background aura and dot-matrix grid in world space.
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
  /** @type {ReturnType<typeof setTimeout> | null} */
  let camSettleTimer = null;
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

    // Warm neutral ambient canvas light-field (subtle amber + sky accents).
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
      if (camSettleTimer !== null) clearTimeout(camSettleTimer);
      camSettleTimer = setTimeout(() => {
        camSettleTimer = null;
        baseDirty = true;
        schedule();
      }, 120);
      if (typeof (/** @type {any} */ (camSettleTimer)?.unref) === "function") {
        /** @type {any} */ (camSettleTimer).unref();
      }
    },
  };
}

/**
 * Collects board item keys whose card/shape bounding boxes fall inside a marquee selection rect
 * (within `tolerance` px), avoiding accidental selection when a drag merely grazes an outer halo.
 *
 * @param {ParentNode} graphHost
 * @param {{ left: number, top: number, right: number, bottom: number }} rect
 * @param {number} [tolerance]
 * @returns {string[]}
 */
export function collectMarqueeContainedKeys(graphHost, rect, tolerance = 6) {
  /** @type {string[]} */
  const matched = [];
  const seen = new Set();
  for (const item of graphHost.querySelectorAll("[data-drag-key]")) {
    const key = item.getAttribute("data-drag-key");
    if (!key || seen.has(key)) continue;
    const boxEl = item.querySelector(".t-node-box, .t-pool-box, .t-src-shape") ?? item;
    const b = boxEl.getBoundingClientRect();
    if (b.width <= 0 || b.height <= 0) continue;
    const contained =
      b.left >= rect.left - tolerance &&
      b.right <= rect.right + tolerance &&
      b.top >= rect.top - tolerance &&
      b.bottom <= rect.bottom + tolerance;
    if (contained) {
      seen.add(key);
      matched.push(key);
    }
  }
  return matched;
}

/**
 * Drops any selected board keys whose seat, inbound source (`src:<name>`), or folded wildcard pool
 * (`pool:<key>`) is no longer present on the active line, returning true if `selectedNodes` changed.
 *
 * @param {Set<string>} selectedNodes
 * @param {ReadonlyMap<string, Record<string, unknown>>} objects
 * @param {readonly { key: string }[] | null} [pools]
 * @returns {boolean}
 */
export function pruneStaleSelectedNodes(selectedNodes, objects, pools = null) {
  if (selectedNodes.size === 0) return false;
  const poolKeys = pools !== null ? new Set(pools.map((p) => `pool:${p.key}`)) : null;
  let changed = false;
  for (const key of [...selectedNodes]) {
    if (key.startsWith("src:")) {
      const name = key.slice(4);
      const obj = objects.get(name);
      if (obj === undefined || "instance" in obj) {
        selectedNodes.delete(key);
        changed = true;
      }
    } else if (key.startsWith("pool:")) {
      if (poolKeys !== null && !poolKeys.has(key)) {
        selectedNodes.delete(key);
        changed = true;
      }
    } else {
      const obj = objects.get(key);
      if (obj === undefined || !("instance" in obj)) {
        selectedNodes.delete(key);
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Cancels any running plane-transition WAAPI animations and clears inline transform overrides.
 * @param {HTMLElement | null} node
 */
export function clearCanvasPlaneAnimations(node) {
  if (node === null) return;
  if (typeof node.getAnimations === "function") {
    for (const anim of node.getAnimations()) anim.cancel();
  }
  node.classList.remove("is-canvas-zoom-ghost");
  node.style.opacity = "";
  node.style.transform = "";
  node.style.transformOrigin = "";
}

/**
 * Runs a 60fps two-plane spatial zoom transition between `#territory-viewport` (single-line seat
 * board) and `#constellation-view` (`All lines` Star-Island cosmos) anchored at the target
 * Star-Island's screen coordinates (or pointer position).
 *
 * @param {{
 *   stageEl: HTMLElement | null,
 *   viewportEl: HTMLElement | null,
 *   constViewEl: HTMLElement | null,
 *   toConstellation: boolean,
 *   animate?: boolean,
 *   originPoint?: { x: number, y: number } | null,
 *   startScale?: number,
 * }} opts
 * @returns {() => void}
 */
export function transitionCanvasModePlane(opts) {
  const {
    stageEl,
    viewportEl,
    constViewEl,
    toConstellation,
    animate = false,
    originPoint = null,
  } = opts;

  clearCanvasPlaneAnimations(viewportEl);
  clearCanvasPlaneAnimations(constViewEl);

  if (viewportEl === null || constViewEl === null) return () => {};

  const reduced =
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const canAnimate =
    animate &&
    !reduced &&
    stageEl !== null &&
    typeof viewportEl.animate === "function" &&
    typeof constViewEl.animate === "function";

  if (!canAnimate) {
    constViewEl.hidden = !toConstellation;
    viewportEl.hidden = toConstellation;
    return () => {};
  }

  let originCss = "50% 50%";
  if (
    originPoint !== null &&
    (originPoint.x !== 0 || originPoint.y !== 0) &&
    typeof stageEl.getBoundingClientRect === "function"
  ) {
    const sr = stageEl.getBoundingClientRect();
    if (sr.width > 0 && sr.height > 0) {
      const ox = Math.max(0, Math.min(sr.width, originPoint.x - sr.left));
      const oy = Math.max(0, Math.min(sr.height, originPoint.y - sr.top));
      originCss = `${Math.round(ox)}px ${Math.round(oy)}px`;
    }
  }

  const incoming = toConstellation ? constViewEl : viewportEl;
  const outgoing = toConstellation ? viewportEl : constViewEl;

  // Hide outgoing synchronously so DOM invariants (`#territory-viewport.hidden` in Overview) hold
  // on frame 0 while `#spatial-flight-layer` carries the shared-element FLIP clones across planes.
  outgoing.hidden = true;
  incoming.hidden = false;
  incoming.style.transformOrigin = originCss;

  const inAnim = incoming.animate(
    toConstellation
      ? [
          { opacity: 0, transform: "scale(1.16)" },
          { opacity: 1, transform: "scale(1)" },
        ]
      : [
          { opacity: 0, transform: "scale(0.84)" },
          { opacity: 1, transform: "scale(1)" },
        ],
    { duration: 320, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
  );

  let settled = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let fallbackTimer = null;
  const finish = () => {
    if (settled) return;
    settled = true;
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    clearCanvasPlaneAnimations(incoming);
    clearCanvasPlaneAnimations(outgoing);
    outgoing.hidden = true;
  };
  inAnim.onfinish = finish;
  fallbackTimer = setTimeout(finish, 360);
  if (typeof (/** @type {any} */ (fallbackTimer)?.unref) === "function") {
    /** @type {any} */ (fallbackTimer).unref();
  }
  return finish;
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
  let userAdjusted = false;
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
  /** @type {ReturnType<typeof setTimeout> | null} */
  let interactTimer = null;

  const markInteracting = () => {
    viewportEl.classList?.add("is-interacting");
    if (interactTimer !== null) clearTimeout(interactTimer);
    interactTimer = setTimeout(() => {
      interactTimer = null;
      viewportEl.classList?.remove("is-interacting");
    }, 240);
    if (typeof (/** @type {any} */ (interactTimer)?.unref) === "function") {
      /** @type {any} */ (interactTimer).unref();
    }
  };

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
    markInteracting();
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
  const syncToolMode = () => {
    viewportEl.classList.toggle("is-select-mode", !spaceHeld && opts.getToolMode() === "select");
  };
  const resetSpacePan = () => {
    if (!spaceHeld) return;
    spaceHeld = false;
    syncToolMode();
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
      ? ".t-node, .t-rescue-flame, .t-operator, .t-port, .t-pool, .t-encl-fold-btn, .t-encl-add, .t-vis-btn, .t-cond-pill, .t-airlock, .t-src, .t-sel-cta, .t-empty-btn"
      : opts.getToolMode() === "select"
        ? ".t-node, .t-rescue-flame, .t-operator, .t-port, .t-pool, .t-encl-fold-btn, .t-encl-add, .t-vis-btn, .t-cond-pill, .t-airlock, .t-src, .t-sel-cta, .t-empty-btn"
        : ".t-node, .t-rescue-flame, .t-operator, .t-port, .t-encl-group, .t-encl-fold-btn, .t-encl-add, .t-pool, .t-vis-btn, .t-cond-pill, .t-airlock, .t-src, .t-sel-cta, .t-empty-btn";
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
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > 2) {
        userAdjusted = true;
      }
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
          userAdjusted = false;
          tx = 0;
          ty = 0;
          scale = 1;
          apply();
          opts.onEnterConstellation();
          return;
        }
        userAdjusted = true;
        zoomTo(next, e.clientX, e.clientY);
      } else {
        userAdjusted = true;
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
      userAdjusted = false;
      tx = 0;
      ty = 0;
      scale = 1;
      apply();
      opts.onEnterConstellation();
      return;
    }
    userAdjusted = true;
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

  /**
   * Fits the SVG canvas cleanly inside the unobstructed viewport area.
   * @param {{ leftPad?: number, rightPad?: number, topPad?: number, bottomPad?: number }} [pad]
   * @param {boolean} [animate]
   * @param {boolean} [clearUserAdjusted]
   */
  const runFitToView = (pad = {}, animate = true, clearUserAdjusted = true) => {
    if (clearUserAdjusted) userAdjusted = false;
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
    let measuredTop = Math.max(18, Math.ceil(98 - r.top));
    let measuredBottom = 68;
    if (typeof document !== "undefined" && typeof document.querySelector === "function") {
      for (const sel of [
        "header.top",
        ".top-notes",
        ".canvas-float-tr",
        ".canvas-controls",
        "#triage-dock .triage-pill",
      ]) {
        const bar = /** @type {HTMLElement | null} */ (document.querySelector(sel));
        if (bar !== null && !bar.hidden && typeof bar.getBoundingClientRect === "function") {
          const bb = bar.getBoundingClientRect();
          if (bb.height > 0 && bb.bottom > r.top) {
            measuredTop = Math.max(measuredTop, Math.ceil(bb.bottom - r.top + 12));
          }
        }
      }
      for (const sel of ["#zoom-hud", "#skydive-pill", "#account-rail"]) {
        const bar = /** @type {HTMLElement | null} */ (document.querySelector(sel));
        if (bar !== null && !bar.hidden && typeof bar.getBoundingClientRect === "function") {
          const bb = bar.getBoundingClientRect();
          if (bb.height > 0 && bb.top < r.bottom) {
            measuredBottom = Math.max(measuredBottom, Math.ceil(r.bottom - bb.top + 10));
          }
        }
      }
    }
    let measuredLeft = 36;
    if (typeof document !== "undefined" && typeof document.querySelector === "function") {
      const railEl = /** @type {HTMLElement | null} */ (document.querySelector("#line-rail"));
      if (railEl !== null && !railEl.hidden) {
        const drawerEl =
          /** @type {HTMLElement | null} */ (railEl.querySelector?.(".lr-drawer")) ?? railEl;
        if (typeof drawerEl.getBoundingClientRect === "function") {
          const rb = drawerEl.getBoundingClientRect();
          if (rb.width > 0 && rb.right > r.left) {
            measuredLeft = Math.max(measuredLeft, Math.ceil(rb.right - r.left + 16));
          }
        }
      }
    }
    const leftPad = pad.leftPad ?? measuredLeft;
    const rightPad = pad.rightPad ?? 36;
    const topPad = pad.topPad ?? measuredTop;
    const bottomPad = pad.bottomPad ?? measuredBottom;
    const sw = Number(svg.getAttribute("width")) || 820;
    const sh = Number(svg.getAttribute("height")) || 380;
    const availW = Math.max(200, r.width - leftPad - rightPad);
    const availH = Math.max(120, r.height - topPad - bottomPad);
    const fit = Math.min(availW / sw, availH / sh);
    const nextScale = Math.max(MIN_SCALE, Math.min(1.06, fit));
    const centeredLeft = (r.width - sw * nextScale) / 2;
    const minTxForLeft = Math.ceil(leftPad - centeredLeft);
    const nextTx =
      pad.leftPad !== undefined
        ? Math.round((leftPad - rightPad) / 2)
        : minTxForLeft > 0
          ? Math.min(minTxForLeft, Math.round((leftPad - rightPad) / 2))
          : 0;
    const minTyForTop = Math.ceil(topPad - r.height / 2 + (sh * nextScale) / 2);
    const nextTy = Math.max(minTyForTop, Math.round((topPad - bottomPad) / 2));
    if (animate) animateTo(nextTx, nextTy, nextScale, 280);
    else {
      cancelCameraAnim();
      scale = nextScale;
      tx = nextTx;
      ty = nextTy;
      apply();
    }
  };

  let autoFittedForTopNotes = false;
  let lastTopNotesFitSig = "";
  let topNotesFitRaf = 0;
  const topNotesEl =
    typeof document !== "undefined" && typeof document.querySelector === "function"
      ? /** @type {HTMLElement | null} */ (document.querySelector(".top-notes"))
      : null;

  const syncTopNotesFit = () => {
    topNotesFitRaf = 0;
    if (userAdjusted || opts.isConstellation()) return;
    if (typeof document !== "undefined" && typeof document.getElementById === "function") {
      const entryDesk = document.getElementById("entry-desk");
      if (entryDesk !== null && !entryDesk.hidden) return;
      const viewNow = document.getElementById("view-now");
      if (viewNow?.hidden) return;
    }
    const vr = viewportEl.getBoundingClientRect();
    if (vr.width < 100 || vr.height < 100) return;
    const svg = worldEl.querySelector("svg");
    if (svg === null) return;

    let hasVisibleNote = false;
    if (topNotesEl?.children) {
      for (let i = 0; i < topNotesEl.children.length; i++) {
        const child = /** @type {HTMLElement | undefined} */ (topNotesEl.children[i]);
        if (child !== undefined && !child.hidden) {
          hasVisibleNote = true;
          break;
        }
      }
    }
    const notesH =
      hasVisibleNote && topNotesEl !== null
        ? Math.round(topNotesEl.getBoundingClientRect().height)
        : 0;

    if (notesH > 0) {
      const sig = `${notesH}:${Math.round(vr.width)}x${Math.round(vr.height)}:${svg.getAttribute("width") ?? ""}x${svg.getAttribute("height") ?? ""}`;
      if (sig === lastTopNotesFitSig) return;
      lastTopNotesFitSig = sig;
      autoFittedForTopNotes = true;
      runFitToView({}, false, false);
    } else if (autoFittedForTopNotes) {
      autoFittedForTopNotes = false;
      lastTopNotesFitSig = "";
      const dock =
        typeof document !== "undefined" && typeof document.getElementById === "function"
          ? document.getElementById("timeline-dock")
          : null;
      if (dock !== null && !dock.classList.contains("is-compact")) {
        runFitToView({}, false, false);
      } else {
        cancelCameraAnim();
        tx = 0;
        ty = 0;
        scale = 1;
        apply();
      }
    }
  };

  const scheduleTopNotesFit = () => {
    if (userAdjusted || topNotesEl === null) return;
    if (typeof requestAnimationFrame === "function") {
      if (topNotesFitRaf === 0) topNotesFitRaf = requestAnimationFrame(syncTopNotesFit);
    } else {
      syncTopNotesFit();
    }
  };

  if (topNotesEl !== null) {
    if (typeof ResizeObserver === "function") {
      const notesRo = new ResizeObserver(scheduleTopNotesFit);
      notesRo.observe(topNotesEl);
      notesRo.observe(viewportEl);
    }
    if (typeof MutationObserver === "function") {
      const notesMo = new MutationObserver(scheduleTopNotesFit);
      notesMo.observe(topNotesEl, {
        attributes: true,
        childList: true,
        subtree: true,
        attributeFilter: ["hidden", "open"],
      });
      const worldMo = new MutationObserver(scheduleTopNotesFit);
      worldMo.observe(worldEl, { childList: true, subtree: true });
    }
  }

  syncToolMode();
  apply();

  return {
    getCamera: () => ({ tx, ty, scale }),
    getScale: () => scale,
    hasUserAdjusted: () => userAdjusted,
    syncToolMode,
    /** @param {number} factor @param {boolean} [animate] */
    zoomBy: (factor, animate = true) => {
      const next = scale * factor;
      if (!opts.isConstellation() && next < SEMANTIC_ZOOM_OUT && factor < 1) {
        cancelCameraAnim();
        userAdjusted = false;
        tx = 0;
        ty = 0;
        scale = 1;
        apply();
        opts.onEnterConstellation();
        return;
      }
      userAdjusted = true;
      if (animate) animateTo(tx, ty, next, 210);
      else zoomTo(next);
    },
    /** @param {boolean} [animate] */
    resetView: (animate = true) => {
      userAdjusted = true;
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
      userAdjusted = true;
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
      runFitToView(pad, animate, true);
    },
  };
}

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
  const camSig = `${Math.round(vpSize.w)}:${Math.round(vpSize.h)}:${Math.round(cam.tx)}:${Math.round(cam.ty)}:${cam.scale.toFixed(3)}`;
  const existing = MINIMAP_CACHE.get(minimapEl);
  if (existing !== undefined && existing.lay === lay && existing.svg.parentNode === minimapEl) {
    existing.onPanToSvg = onPanToSvg;
    if (minimapEl.dataset["mmCamSig"] === camSig) return;
    minimapEl.dataset["mmCamSig"] = camSig;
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
  minimapEl.dataset["mmCamSig"] = camSig;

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
