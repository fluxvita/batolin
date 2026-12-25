// Shared SVG helpers, state labels, and motion primitives for the board canvas.

import { textElement } from "./text.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/** @type {Record<string, string>} */
export const SEAT_STATE_TEXT = {
  working: "working",
  running: "running",
  idle: "idle",
  blocked: "blocked",
  failed: "failed",
  start_failed: "start fail",
  starting: "starting",
  stopped: "stopped",
  unknown: "offline",
};

/** @param {Document} doc @param {string} tag @param {unknown} text @param {{ className?: string }} [o] */
export const te = (doc, tag, text, o) => textElement(doc, tag, text, o);

/** @param {Document} doc @param {string} tag @param {Record<string, string | number>} attrs */
export function svgEl(doc, tag, attrs) {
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

/** For how long two cards are marked where nothing may move. */
const MARK_MS = 900;

/**
 * Marks cards with a frame that stands still and goes again: what is shown of a message where the
 * person's system asks for less motion.
 * @param {SVGElement | null} fxSvg
 * @param {import("./graph.js").TerritoryLayout | null} lay
 * @param {string[]} keys
 * @param {"gold" | "blue"} [tone]
 */
export function markSeats(fxSvg, lay, keys, tone = "blue") {
  if (fxSvg === null || lay === null) return;
  for (const key of keys) {
    const b = lay.anchors.get(key);
    if (b === undefined) continue;
    const frame = svgEl(fxSvg.ownerDocument, "rect", {
      x: Math.round(b.x - 3),
      y: Math.round(b.y - 3),
      width: Math.round(b.w + 6),
      height: Math.round(b.h + 6),
      rx: 10,
      class: `fx-seat-mark${tone === "gold" ? " is-gold" : ""}`,
    });
    fxSvg.append(frame);
    setTimeout(() => frame.remove(), MARK_MS);
  }
}

/** For how long a bead is on its way: short, and long enough for the eye to follow. */
const FLIGHT_MS = 900;

/**
 * A bead that goes from one card to another on the persistent FX layer (`#canvas-fx-layer`, which
 * drawing the board again does not touch), with a trail, and a number where it stands for several.
 * It only lands: the ripple is emitTargetRipple's, for what is delivered (message-flight.js).
 * @param {SVGElement | null} fxSvg
 * @param {import("./graph.js").TerritoryLayout | null} lay
 * @param {string} fromKey `__person__`, or a seat
 * @param {string} toKey
 * @param {{ tone?: "gold" | "blue", count?: number, onLanded?: () => void }} [o] `onLanded`: called
 *   once, also when nothing can be drawn (a card not on the board, or both in one folded group).
 */
export function launchSignalPulse(fxSvg, lay, fromKey, toKey, o = {}) {
  const landed = o.onLanded ?? (() => {});
  const a = lay?.anchors.get(fromKey);
  const b = lay?.anchors.get(toKey);
  if (fxSvg === null || a === undefined || b === undefined || a === b) return landed();
  if (prefersReducedMotion()) {
    markSeats(fxSvg, lay, [fromKey, toKey], o.tone);
    return landed();
  }
  const doc = fxSvg.ownerDocument;
  const gold = o.tone === "gold" ? " is-gold" : "";
  const sx = a.x + a.w / 2;
  const sy = a.y + a.h / 2;
  const ex = b.x + b.w / 2;
  const ey = b.y + b.h / 2;
  const mx = (sx + ex) / 2;
  const my = Math.min(sy, ey) - Math.max(32, Math.abs(ex - sx) * 0.14);
  const trail = svgEl(doc, "path", {
    d: `M ${Math.round(sx)} ${Math.round(sy)} Q ${Math.round(mx)} ${Math.round(my)} ${Math.round(ex)} ${Math.round(ey)}`,
    class: `fx-trail${gold}`,
  });
  const halo = svgEl(doc, "circle", { cx: 0, cy: 0, r: 11, class: `fx-bead-halo${gold}` });
  const bead = svgEl(doc, "circle", { cx: 0, cy: 0, r: 5.5, class: `fx-bead${gold}` });
  const group = svgEl(doc, "g", {});
  const head = svgEl(doc, "g", { transform: `translate(${Math.round(sx)} ${Math.round(sy)})` });
  head.append(halo, bead);
  const count = o.count ?? 1;
  if (count > 1) {
    const n = svgEl(doc, "text", { x: 12, y: -9, class: "fx-count" });
    n.textContent = `×${count}`;
    head.append(n);
  }
  group.append(trail, head);
  fxSvg.append(group);
  const path = /** @type {SVGPathElement} */ (trail);
  const total = path.getTotalLength();
  trail.setAttribute("stroke-dasharray", `${total.toFixed(1)} ${total.toFixed(1)}`);
  trail.setAttribute("stroke-dashoffset", total.toFixed(1));
  const t0 = performance.now();
  const tick = (/** @type {number} */ now) => {
    const p = Math.min(1, Math.max(0, (now - t0) / FLIGHT_MS));
    if (p === 1) {
      group.remove();
      landed();
      return;
    }
    // Slow at both ends, so that where it comes from is seen too.
    const e = p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2;
    const pt = path.getPointAtLength(total * e);
    head.setAttribute("transform", `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`);
    trail.setAttribute("stroke-dashoffset", (total * (1 - e)).toFixed(1));
    trail.setAttribute("opacity", (p > 0.7 ? (1 - p) / 0.3 : 0.88).toFixed(2));
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Builds a chamfered octagonal polygon points string for sculptural Hub Command Cores. */
export function octagonPoints(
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
export function intakeWedgePoints(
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
