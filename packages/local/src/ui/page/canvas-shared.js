// Shared SVG helpers, state labels, and motion primitives for the board canvas.

import { textElement } from "./text.js";
import { t as say } from "./words-board.js";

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
  unknown: "unknown",
};

/**
 * Whether a seat object represents an offline/unreachable holder (spec §4.7 / §4.14).
 * A live/local seat reporting `state: "unknown"` (for example, a joined session whose adapter
 * does not report idle/working state) has `remote_reason: null` and is NOT offline.
 * @param {Record<string, unknown> | null | undefined} obj
 * @param {string} [st]
 * @returns {boolean}
 */
export function isSeatOffline(obj, st = "") {
  if (st === "offline") return true;
  if (obj === null || obj === undefined) return false;
  const raw = typeof obj["state"] === "string" ? obj["state"] : st;
  if (raw === "offline") return true;
  if (raw !== "unknown") return false;
  const reason = typeof obj["remote_reason"] === "string" ? obj["remote_reason"] : "";
  return reason === "holder_offline" || reason === "offline";
}

/** @param {string} st @returns {string} */
function knownStateLabel(st) {
  switch (st) {
    case "working":
      return say("canvas.stateWorking");
    case "running":
      return say("canvas.stateRunning");
    case "idle":
      return say("canvas.stateIdle");
    case "blocked":
      return say("canvas.stateBlocked");
    case "failed":
      return say("canvas.stateFailed");
    case "start_failed":
      return say("canvas.stateStartFailed");
    case "starting":
      return say("canvas.stateStarting");
    case "stopped":
      return say("canvas.stateStopped");
    case "offline":
      return say("canvas.stateOffline");
    default:
      return SEAT_STATE_TEXT[st] ?? st;
  }
}

/**
 * Honest display label for a seat's state object (spec §4.7 / §4.14).
 * Never labels a live `state: "unknown"` seat `"offline"`.
 * @param {Record<string, unknown> | null | undefined} obj
 * @param {string} st normalized `stateClass(obj["state"])`
 * @returns {string}
 */
export function seatStateLabel(obj, st) {
  if (st !== "unknown") return knownStateLabel(st);
  if (obj !== null && obj !== undefined && obj["state"] === "offline") {
    return say("canvas.stateOffline");
  }
  const reason =
    obj !== null &&
    obj !== undefined &&
    typeof obj["remote_reason"] === "string" &&
    obj["remote_reason"] !== ""
      ? obj["remote_reason"]
      : "";
  if (reason === "holder_offline" || reason === "offline") return say("canvas.stateOffline");
  if (reason !== "") return reason.replaceAll("_", " ");
  const hasInstance =
    obj !== null &&
    obj !== undefined &&
    typeof obj["instance"] === "string" &&
    obj["instance"] !== "";
  return hasInstance ? say("canvas.stateJoined") : say("canvas.stateUnknown");
}

/**
 * Visual column width counting CJK/full-width glyphs (`U+2E80+`) as ~1.85 ASCII columns so SVG
 * pill and capsule `<rect>` widths never clip or crowd icons in Chinese.
 * @param {string} text
 * @returns {number}
 */
export function visualCols(text) {
  let cols = 0;
  for (const ch of text) cols += (ch.codePointAt(0) ?? 0) > 0x2e7f ? 1.85 : 1;
  return cols;
}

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
 * A bead that goes along a line of the board, from its beginning to its end, with a number where it
 * stands for several; the line is brighter meanwhile. It is drawn on the persistent FX layer
 * (`#canvas-fx-layer`, over the board and with the same measures), but goes by the line as it is on
 * the board now, looked for anew each time: the board is drawn again, and its cards are moved, while
 * the bead is on its way.
 *
 * It only lands: the ripple is emitTargetRipple's, for what is delivered (message-flight.js).
 * @param {SVGElement | null} fxSvg
 * @param {() => SVGPathElement | { path: SVGPathElement, reverse?: boolean } | null} line the line on the board, or null when it has none
 * @param {{ tone?: "gold" | "blue", count?: number, onLanded?: () => void }} [o] `onLanded`: called
 *   once, also when there is nothing to go along.
 */
export function launchSignalPulse(fxSvg, line, o = {}) {
  const landed = o.onLanded ?? (() => {});
  const resolveLine = () => {
    const raw = line();
    if (raw === null) return null;
    if ("path" in raw) return { path: raw.path, reverse: raw.reverse === true };
    return { path: raw, reverse: false };
  };
  if (fxSvg === null || resolveLine() === null) return landed();
  const doc = fxSvg.ownerDocument;
  const gold = o.tone === "gold";
  const cls = gold ? " is-gold" : "";
  const bead = svgEl(doc, "g", {});
  bead.append(
    svgEl(doc, "circle", { cx: 0, cy: 0, r: 11, class: `fx-bead-halo${cls}` }),
    svgEl(doc, "circle", { cx: 0, cy: 0, r: 5.5, class: `fx-bead${cls}` }),
  );
  const count = o.count ?? 1;
  if (count > 1) {
    const n = svgEl(doc, "text", { x: 12, y: -9, class: "fx-count" });
    n.textContent = `×${count}`;
    bead.append(n);
  }
  const carrying = ["is-carrying", ...(gold ? ["is-urgent"] : [])];
  /** @param {number} e how far along, 0 to 1 */
  const place = (e) => {
    const resolved = resolveLine();
    // Gone from the board (its card folded away): the bead stays where it was, for what is left.
    if (resolved === null) return;
    const { path, reverse } = resolved;
    path.classList.add(...carrying);
    const t = reverse ? 1 - e : e;
    const pt = path.getPointAtLength(path.getTotalLength() * t);
    bead.setAttribute("transform", `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`);
  };
  place(0);
  fxSvg.append(bead);
  const t0 = performance.now();
  const tick = (/** @type {number} */ now) => {
    const p = Math.min(1, Math.max(0, (now - t0) / FLIGHT_MS));
    if (p === 1) {
      bead.remove();
      resolveLine()?.path.classList.remove(...carrying);
      landed();
      return;
    }
    // Slow at both ends, so that where it comes from is seen too.
    place(p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2);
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
