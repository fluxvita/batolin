// Pure UI motion, WAAPI FLIP choreography, Web Audio chimes & liquid-morph SVG helpers.
// Pure DOM nodes only; 100% CSP safe.

/** @returns {boolean} */
export function prefersReducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** @type {WeakMap<HTMLElement, number>} */
const surfaceHideTimers = new WeakMap();
/** @type {WeakMap<HTMLElement, number>} */
const surfaceShowRafs = new WeakMap();

/** @param {HTMLElement | null} node */
function cancelElementAnimations(node) {
  if (node === null || typeof node.getAnimations !== "function") return;
  for (const anim of node.getAnimations()) {
    if (typeof anim?.cancel === "function") anim.cancel();
  }
}

/**
 * Smoothly opens an animated overlay surface + optional backdrop.
 * @param {HTMLElement} surface
 * @param {HTMLElement | null} [backdrop]
 * @param {() => void} [onDepthSync]
 */
export function showOverlaySurface(surface, backdrop = null, onDepthSync) {
  const prevTimer = surfaceHideTimers.get(surface);
  if (prevTimer !== undefined) {
    clearTimeout(prevTimer);
    surfaceHideTimers.delete(surface);
  }
  const prevRaf = surfaceShowRafs.get(surface);
  if (prevRaf !== undefined) {
    cancelAnimationFrame(prevRaf);
    surfaceShowRafs.delete(surface);
  }
  cancelElementAnimations(surface);
  cancelElementAnimations(backdrop);
  const wasHidden = surface.hidden;
  if (backdrop !== null) backdrop.hidden = false;
  surface.hidden = false;
  onDepthSync?.();
  if (wasHidden) {
    surface.classList.remove("is-open");
    backdrop?.classList.remove("is-open");
    const rafId = requestAnimationFrame(() => {
      surfaceShowRafs.delete(surface);
      if (!surface.hidden) {
        surface.classList.add("is-open");
        backdrop?.classList.add("is-open");
      }
    });
    surfaceShowRafs.set(surface, rafId);
  } else {
    surface.classList.add("is-open");
    backdrop?.classList.add("is-open");
  }
}

/**
 * Smoothly closes an animated overlay surface before hiding it.
 * @param {HTMLElement} surface
 * @param {HTMLElement | null} [backdrop]
 * @param {{ immediate?: boolean, onDepthSync?: () => void }} [opts]
 */
export function hideOverlaySurface(surface, backdrop = null, opts = {}) {
  const prevRaf = surfaceShowRafs.get(surface);
  if (prevRaf !== undefined) {
    cancelAnimationFrame(prevRaf);
    surfaceShowRafs.delete(surface);
  }
  cancelElementAnimations(surface);
  cancelElementAnimations(backdrop);
  opts.onDepthSync?.();
  if (surface.hidden) return;
  surface.classList.remove("is-open");
  backdrop?.classList.remove("is-open");
  const delay = prefersReducedMotion() || opts.immediate === true ? 0 : 210;
  const prevTimer = surfaceHideTimers.get(surface);
  if (prevTimer !== undefined) clearTimeout(prevTimer);
  if (delay === 0) {
    surface.hidden = true;
    if (backdrop !== null) backdrop.hidden = true;
    surfaceHideTimers.delete(surface);
    return;
  }
  const tid = window.setTimeout(() => {
    if (!surface.classList.contains("is-open")) {
      surface.hidden = true;
      if (backdrop !== null) backdrop.hidden = true;
    }
    surfaceHideTimers.delete(surface);
  }, delay);
  surfaceHideTimers.set(surface, tid);
}

/**
 * The groups whose ground is kept in place: what is to be under it, by the ground.
 * @type {WeakMap<HTMLElement, { activeSelector: string, extraClass: string }>}
 */
const grounds = new WeakMap();

/**
 * Puts the ground of a group of buttons under the chosen one, and keeps it there when the group is
 * shown only later or its size changes.
 * @param {string} sliderId
 * @param {string} activeSelector
 * @param {string} [extraClass]
 */
export function updateSegmentedSlider(sliderId, activeSelector, extraClass = "") {
  const slider = document.getElementById(sliderId);
  if (slider === null) return;
  const watched = grounds.has(slider);
  grounds.set(slider, { activeSelector, extraClass });
  placeGround(slider, sliderId);
  const group = slider.parentElement;
  if (watched || group === null || typeof ResizeObserver !== "function") return;
  const ro = new ResizeObserver(() => placeGround(slider, sliderId));
  // The buttons too: one may get another width in a group that keeps its own.
  for (const x of [group, ...group.children]) if (x !== slider) ro.observe(x);
}

/** @param {HTMLElement} slider @param {string} sliderId */
function placeGround(slider, sliderId) {
  const chosen = grounds.get(slider);
  if (chosen === undefined) return;
  const { activeSelector, extraClass } = chosen;
  const active = document.querySelector(activeSelector);
  if (!(active instanceof HTMLElement)) return;
  const w = active.offsetWidth;
  if (w <= 0) {
    slider.style.opacity = "0";
    return;
  }
  slider.style.opacity = "1";
  slider.style.width = `${w}px`;
  slider.style.transform = `translateX(${active.offsetLeft}px)`;
  if (sliderId !== "nav-slider") {
    slider.className = extraClass ? `seg-slider ${extraClass}` : "seg-slider";
  }
}

/**
 * In-place FLIP button morph: smoothly stretches/contracts a button's geometry and shifts its
 * chromatic tone when transforming into another state.
 * @param {HTMLElement | null} btn
 * @param {Node[] | null} nextNodes
 * @param {{ morphClass?: string, revertMs?: number }} [opts]
 */
export function morphButtonInPlace(btn, nextNodes, opts = {}) {
  if (btn === null) return;
  const before = btn.getBoundingClientRect();
  const prevNodes = nextNodes !== null ? [...btn.childNodes] : null;
  if (opts.morphClass) btn.classList.add(opts.morphClass);
  if (nextNodes !== null) btn.replaceChildren(...nextNodes);
  const after = btn.getBoundingClientRect();
  if (
    !prefersReducedMotion() &&
    typeof btn.animate === "function" &&
    before.width > 0 &&
    after.width > 0
  ) {
    const sx = Math.max(0.72, Math.min(1.45, before.width / after.width));
    const sy = Math.max(0.84, Math.min(1.22, before.height / Math.max(1, after.height)));
    btn.animate(
      [
        { transform: `scale(${sx.toFixed(3)}, ${sy.toFixed(3)})` },
        { transform: "scale(1.03, 0.98)", offset: 0.62 },
        { transform: "scale(1, 1)" },
      ],
      { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }
  if (opts.revertMs !== undefined && opts.revertMs > 0) {
    window.setTimeout(() => {
      if (!btn.isConnected) return;
      const b2 = btn.getBoundingClientRect();
      if (opts.morphClass) btn.classList.remove(opts.morphClass);
      if (prevNodes !== null) btn.replaceChildren(...prevNodes);
      const a2 = btn.getBoundingClientRect();
      if (
        !prefersReducedMotion() &&
        typeof btn.animate === "function" &&
        b2.width > 0 &&
        a2.width > 0
      ) {
        const rx = Math.max(0.72, Math.min(1.45, b2.width / a2.width));
        btn.animate([{ transform: `scaleX(${rx.toFixed(3)})` }, { transform: "scaleX(1)" }], {
          duration: 240,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        });
      }
    }, opts.revertMs);
  }
}

/**
 * Shared-element Button -> Surface FLIP morph: expands a floating panel directly out of the
 * trigger button's screen rectangle (or collapses it back into that button on close).
 * @param {Element | null} triggerEl
 * @param {HTMLElement} surface
 * @param {boolean} [reverse]
 */
export function morphSurfaceWithTrigger(triggerEl, surface, reverse = false) {
  cancelElementAnimations(surface);
  if (prefersReducedMotion() || triggerEl === null || typeof surface.animate !== "function") return;
  const from = triggerEl.getBoundingClientRect();
  const to = surface.getBoundingClientRect();
  if (from.width <= 0 || to.width <= 0 || to.height <= 0) return;
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const sx = Math.max(0.18, Math.min(1.1, from.width / to.width));
  const sy = Math.max(0.16, Math.min(1.1, from.height / to.height));
  const isCentered = surface.id === "cmd-palette";
  const baseT = isCentered ? "translateX(-50%) " : "";
  const compact = `${baseT}translate(${Math.round(dx)}px, ${Math.round(dy)}px) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
  const expanded = `${baseT}translate(0px, 0px) scale(1, 1)`;
  surface.animate(
    reverse
      ? [
          { transform: expanded, opacity: 1, borderRadius: "10px" },
          { transform: compact, opacity: 0, borderRadius: "6px" },
        ]
      : [
          { transform: compact, opacity: 0.25, borderRadius: "6px" },
          { transform: expanded, opacity: 1, borderRadius: "10px" },
        ],
    { duration: reverse ? 200 : 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
}

/**
 * Resolves the live screen-space center of a canvas anchor (`__person__` or `@seat`).
 * @param {string} targetSeat
 */
export function screenPointForCanvasAnchor(targetSeat) {
  const graph = document.getElementById("territory-graph");
  if (graph !== null) {
    const sel =
      targetSeat === "__person__"
        ? '[data-drag-key="__person__"]'
        : `[data-seat="${CSS.escape(targetSeat)}"]`;
    const node = graph.querySelector(sel);
    if (node !== null) {
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }
  }
  const stage = document.getElementById("canvas-stage");
  if (stage !== null) {
    const sr = stage.getBoundingClientRect();
    return { x: sr.left + sr.width * 0.5, y: sr.top + sr.height * 0.44 };
  }
  return { x: window.innerWidth * 0.5, y: window.innerHeight * 0.44 };
}

/**
 * Signature Motion: morphs a clicked action button into a luminous cerulean->gold orb pill that
 * arcs into the target seat on canvas and dissolves into the FX layer.
 * @param {Element | null} btn
 * @param {string} targetSeat
 * @param {"blue" | "gold"} [tone]
 */
export function dissolveButtonIntoCanvas(btn, targetSeat, tone = "blue") {
  if (prefersReducedMotion() || btn === null) return;
  const layer = document.getElementById("morph-layer");
  if (layer === null) return;
  const from = btn.getBoundingClientRect();
  if (from.width <= 0 || from.height <= 0) return;
  const dest = screenPointForCanvasAnchor(targetSeat);
  const orb = document.createElement("div");
  orb.className = `morph-orb${tone === "gold" ? " is-gold" : ""}`;
  layer.append(orb);

  const startX = from.left;
  const startY = from.top;
  const midX = (startX + from.width / 2 + dest.x) / 2 - 11;
  const midY = Math.min(startY, dest.y) - 36;
  const endX = dest.x - 7;
  const endY = dest.y - 7;

  if (typeof orb.animate !== "function") {
    orb.remove();
    return;
  }
  const anim = orb.animate(
    [
      {
        transform: `translate(${Math.round(startX)}px, ${Math.round(startY)}px)`,
        width: `${Math.round(from.width)}px`,
        height: `${Math.round(from.height)}px`,
        opacity: 0.96,
        backgroundPosition: "15% 50%",
      },
      {
        transform: `translate(${Math.round(midX)}px, ${Math.round(midY)}px)`,
        width: "22px",
        height: "22px",
        opacity: 1,
        backgroundPosition: "62% 50%",
        offset: 0.34,
      },
      {
        transform: `translate(${Math.round(endX)}px, ${Math.round(endY)}px)`,
        width: "14px",
        height: "14px",
        opacity: 0.95,
        backgroundPosition: "100% 50%",
        offset: 0.84,
      },
      {
        transform: `translate(${Math.round(endX)}px, ${Math.round(endY)}px) scale(2.3)`,
        width: "14px",
        height: "14px",
        opacity: 0,
        backgroundPosition: "100% 50%",
      },
    ],
    { duration: 430, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
  );
  anim.onfinish = () => orb.remove();
  window.setTimeout(() => orb.remove(), 520);
}

/** Triggers a crisp 240ms horizontal wobble when submitting an invalid/empty form. @param {HTMLElement} target */
export function triggerShake(target) {
  if (prefersReducedMotion()) return;
  target.classList.remove("is-shake");
  void target.offsetWidth;
  target.classList.add("is-shake");
  window.setTimeout(() => target.classList.remove("is-shake"), 280);
}

/** Plays a subtle scale+fade cross-enter on the canvas graph when switching lines. */
export function animateCanvasLineEnter() {
  if (prefersReducedMotion()) return;
  const g = document.getElementById("territory-graph");
  if (g === null || typeof g.animate !== "function") return;
  g.animate(
    [
      { opacity: 0.15, transform: "scale(0.972)" },
      { opacity: 1, transform: "scale(1)" },
    ],
    { duration: 210, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
}

/** CSP-safe thumbnail rendering via `<canvas>` + `createImageBitmap`. @param {File} file @param {HTMLCanvasElement} canvas */
export async function drawImageThumb(file, canvas) {
  if (typeof createImageBitmap !== "function") return;
  try {
    const bmp = await createImageBitmap(file);
    const ctx = canvas.getContext("2d");
    if (ctx !== null) {
      const scale = Math.max(canvas.width / bmp.width, canvas.height / bmp.height);
      const dw = bmp.width * scale;
      const dh = bmp.height * scale;
      ctx.drawImage(bmp, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
    }
    bmp.close();
  } catch {
    // Ignore decode failure.
  }
}

/** @type {AudioContext | null} */
let sharedAudioCtx = null;

/**
 * Plays a clean synthesized Web Audio chime (P1: soft 2-note E5->B5; P0: urgent 3-note A5->D6->E6).
 * @param {boolean} urgent
 * @param {boolean} enabled
 */
export function playNotificationChime(urgent, enabled) {
  if (!enabled) return;
  try {
    const AudioCtor =
      window.AudioContext ??
      /** @type {typeof AudioContext | undefined} */ (
        /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (window))[
          "webkitAudioContext"
        ]
      );
    if (AudioCtor === undefined) return;
    if (sharedAudioCtx === null) sharedAudioCtx = new AudioCtor();
    const ctx = sharedAudioCtx;
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    const nowT = ctx.currentTime;
    const notes = urgent ? [880, 1174.66, 1318.51] : [659.25, 987.77];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, nowT + i * 0.11);
      gain.gain.setValueAtTime(0.0001, nowT + i * 0.11);
      gain.gain.exponentialRampToValueAtTime(urgent ? 0.14 : 0.11, nowT + i * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, nowT + i * 0.11 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(nowT + i * 0.11);
      osc.stop(nowT + i * 0.11 + 0.26);
    });
  } catch {
    // Ignore autoplay restrictions before first gesture.
  }
}

/**
 * Builds a pure-DOM conserved-dot SVG morph icon (`• -> ○ -> ? / ! / ✓`) for the top liquid banner.
 * @param {"question" | "alert" | "done"} tone
 */
export function makeLiquidMorphSvg(tone) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const ringColor = tone === "alert" ? "#e11d48" : tone === "done" ? "#10b981" : "#f5b82e";
  const glyphColor = tone === "alert" ? "#e11d48" : tone === "done" ? "#059669" : "#b86b00";

  const ring = document.createElementNS(ns, "circle");
  ring.setAttribute("class", "ln-m-ring");
  ring.setAttribute("cx", "12");
  ring.setAttribute("cy", "12");
  ring.setAttribute("r", "8.4");
  ring.setAttribute("stroke", ringColor);

  const path = document.createElementNS(ns, "path");
  path.setAttribute("class", "ln-m-stroke");
  path.setAttribute(
    "d",
    tone === "alert"
      ? "M 12 6.6 L 12 13.4"
      : tone === "done"
        ? "M 7.5 12.3 L 10.6 15.4 L 16.6 8.8"
        : "M 9.1 9.5 C 9.1 6.4 14.9 6.4 14.9 9.5 C 14.9 11.4 12.6 11.9 12 13.3",
  );
  path.setAttribute("stroke", glyphColor);

  const dot = document.createElementNS(ns, "circle");
  dot.setAttribute("class", tone === "done" ? "ln-m-dot is-done-dot" : "ln-m-dot");
  dot.setAttribute("cx", "12");
  dot.setAttribute("cy", "12");
  dot.setAttribute("r", "1.7");
  dot.setAttribute("fill", ringColor);

  svg.append(ring, path, dot);
  return svg;
}

/**
 * Binds 60fps damped GPU pre-tension + trackpad pinch-to-collapse (and optional pinch-out expand)
 * on a drawer surface, supporting both Chromium (`wheel` with `ctrlKey`/`metaKey`) and macOS
 * Safari / WKWebView (`gesturestart`/`gesturechange`/`gestureend`). Ordinary two-finger scrolling
 * passes through untouched.
 *
 * @param {HTMLElement | null} drawerEl
 * @param {{
 *   isOpen: () => boolean,
 *   planeEl?: () => HTMLElement | null,
 *   onPinchIn: () => void,
 *   onPinchOut?: () => void,
 *   canPinchOut?: () => boolean,
 *   pinchInThreshold?: number,
 *   pinchOutThreshold?: number,
 *   cooldownMs?: number,
 * }} opts
 * @returns {() => void} cleanup function
 */
export function bindDrawerPinchGesture(drawerEl, opts) {
  if (drawerEl === null) return () => {};
  const pinchInThreshold = opts.pinchInThreshold ?? 0.85;
  const pinchOutThreshold = opts.pinchOutThreshold ?? 1.18;
  const cooldownMs = opts.cooldownMs ?? 400;

  let accumScale = 1;
  let liveVisualScale = 1;
  let resetTimer = 0;
  let cooldownUntil = 0;
  let gestureTriggered = false;

  const getPlane = () => opts.planeEl?.() ?? drawerEl;

  const clearTimer = () => {
    if (resetTimer !== 0) {
      globalThis.clearTimeout(resetTimer);
      resetTimer = 0;
    }
  };

  const springBackPlane = () => {
    clearTimer();
    const plane = getPlane();
    const fromS = liveVisualScale;
    accumScale = 1;
    liveVisualScale = 1;
    if (plane === null) return;
    plane.style.transform = "";
    if (
      !prefersReducedMotion() &&
      Math.abs(fromS - 1) > 0.008 &&
      typeof plane.animate === "function"
    ) {
      const anim = plane.animate(
        [{ transform: `scale(${fromS.toFixed(3)})` }, { transform: "scale(1)" }],
        { duration: 210, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      anim.onfinish = () => {
        plane.style.transformOrigin = "";
      };
    } else {
      plane.style.transformOrigin = "";
    }
  };

  /** @param {number} rawScale @param {boolean} allowOut */
  const applyVisualTension = (rawScale, allowOut) => {
    if (prefersReducedMotion()) return;
    const plane = getPlane();
    if (plane === null) return;
    const damped = 1 + (rawScale - 1) * 0.58;
    const maxS = allowOut ? 1.12 : 1;
    liveVisualScale = Math.max(0.88, Math.min(maxS, damped));
    plane.style.transformOrigin = "center center";
    plane.style.transform = `scale(${liveVisualScale.toFixed(3)})`;
  };

  /** @param {number} now */
  const triggerPinchIn = (now) => {
    clearTimer();
    accumScale = 1;
    liveVisualScale = 1;
    cooldownUntil = now + cooldownMs;
    const plane = getPlane();
    if (plane !== null) {
      plane.style.transform = "";
      plane.style.transformOrigin = "";
    }
    opts.onPinchIn();
  };

  /** @param {number} now */
  const triggerPinchOut = (now) => {
    clearTimer();
    accumScale = 1;
    liveVisualScale = 1;
    cooldownUntil = now + cooldownMs;
    const plane = getPlane();
    if (plane !== null) {
      plane.style.transform = "";
      plane.style.transformOrigin = "";
    }
    opts.onPinchOut?.();
  };

  /** @param {WheelEvent} e */
  const onWheel = (e) => {
    if ((!e.ctrlKey && !e.metaKey) || !opts.isOpen()) return;
    e.preventDefault();
    e.stopPropagation();

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now < cooldownUntil) return;

    clearTimer();
    resetTimer = Number(globalThis.setTimeout(springBackPlane, 220));

    const factor = Math.exp(-e.deltaY * 0.012);
    accumScale = Math.max(0.45, Math.min(2.2, accumScale * factor));
    const allowOut = Boolean(opts.onPinchOut !== undefined && (opts.canPinchOut?.() ?? true));

    applyVisualTension(accumScale, allowOut);

    if (accumScale < pinchInThreshold) {
      triggerPinchIn(now);
      return;
    }
    if (allowOut && accumScale > pinchOutThreshold) {
      triggerPinchOut(now);
    }
  };

  /** @param {Event} e */
  const onGestureStart = (e) => {
    if (!opts.isOpen()) return;
    e.preventDefault();
    e.stopPropagation();
    clearTimer();
    gestureTriggered = false;
    accumScale = 1;
    liveVisualScale = 1;
  };

  /** @param {Event} e */
  const onGestureChange = (e) => {
    if (!opts.isOpen()) return;
    e.preventDefault();
    e.stopPropagation();
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (gestureTriggered || now < cooldownUntil) return;
    const gScale = /** @type {{ scale?: number }} */ (/** @type {unknown} */ (e)).scale ?? 1;
    const allowOut = Boolean(opts.onPinchOut !== undefined && (opts.canPinchOut?.() ?? true));
    applyVisualTension(gScale, allowOut);
    if (gScale < pinchInThreshold) {
      gestureTriggered = true;
      triggerPinchIn(now);
      return;
    }
    if (allowOut && gScale > pinchOutThreshold) {
      gestureTriggered = true;
      triggerPinchOut(now);
    }
  };

  /** @param {Event} e */
  const onGestureEnd = (e) => {
    if (!opts.isOpen()) return;
    e.preventDefault();
    e.stopPropagation();
    if (!gestureTriggered) springBackPlane();
    gestureTriggered = false;
  };

  drawerEl.addEventListener("wheel", onWheel, { passive: false });
  drawerEl.addEventListener("gesturestart", onGestureStart);
  drawerEl.addEventListener("gesturechange", onGestureChange);
  drawerEl.addEventListener("gestureend", onGestureEnd);

  return () => {
    clearTimer();
    drawerEl.removeEventListener("wheel", onWheel);
    drawerEl.removeEventListener("gesturestart", onGestureStart);
    drawerEl.removeEventListener("gesturechange", onGestureChange);
    drawerEl.removeEventListener("gestureend", onGestureEnd);
  };
}
