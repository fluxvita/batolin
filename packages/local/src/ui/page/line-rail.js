// Full-height Rectangular Frosted Glass Drawer with Real-Time Soft-Body Line Spheres:
// - Rest state (56px): full-size Morandi soft spheres physically SQUEEZED inside the narrow left
//   glass chamber via live closed Power-Voronoi + wall-plane filleting (ZERO clipping/cutting,
//   unbroken closed contours, intact concentric dashed rings, organic tilted neighbor seams,
//   full-height volume-preserving proportions).
// - Hover peek state (254px): drawer slides smoothly wider in lockstep 60fps rAF while the exact
//   same bubbles elastically peel off the glass walls and relax into round 1:1 unclipped spheres.
// Pure DOM & SVG node construction — zero string-to-HTML, zero data: URLs, 100% CSP compliant.

import { svgEl, te } from "./canvas-shared.js";
import {
  clipPolygonHalfPlane,
  MORANDI_HUE_KEYS,
  MORANDI_HUES,
  mergeCloseVertices,
  PEBBLE_LIGHT_VARIANTS,
  polygonToFilletedPath,
  SOFT_COSMOS_CONFIG,
} from "./graph.js";
import { getLanguage } from "./i18n.js";
import { prefersReducedMotion } from "./motion.js";
import { visible } from "./text.js";
import { t as say } from "./words-board.js";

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
 *   idx?: number,
 *   softRest?: { restCx: number, restCy: number, restRx: number, restRy: number, r: number },
 *   railStage?: { left: number, top: number, w: number, h: number },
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
const MAX_REST_BUS_LANES = 5;
const MAX_OVERFLOW_BUS_LANES = 4;
const PEEK_OPEN_DELAY_MS = 105;
const PEEK_CLOSE_DELAY_MS = 150;
const DRAWER_TRANSITION_MS = 370;

/** @param {number} a @param {number} b @param {number} t */
function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** @param {number} v */
function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

/**
 * Escapes an attribute selector value safely in both browsers (`CSS.escape`) and synthetic DOMs.
 * @param {string} raw
 */
function escAttr(raw) {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(raw);
  }
  return raw.replace(/["\\]/g, "\\$&");
}

/**
 * Generates an axis-aligned convex ellipse polygon (`rx === ry` => exact regular circle).
 * @param {number} cx
 * @param {number} cy
 * @param {number} rx
 * @param {number} ry
 * @param {number} [sides]
 * @returns {{ x: number, y: number }[]}
 */
function buildEllipsePolygon(cx, cy, rx, ry, sides = 56) {
  /** @type {{ x: number, y: number }[]} */
  const pts = [];
  for (let i = 0; i < sides; i += 1) {
    const ang = (i / sides) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(ang) * rx, y: cy + Math.sin(ang) * ry });
  }
  return pts;
}

/**
 * Computes exact 2D shoelace polygon centroid so labels sit dead-center inside any squished bubble.
 * @param {readonly { x: number, y: number }[]} pts
 * @param {number} fallbackX
 * @param {number} fallbackY
 * @returns {{ x: number, y: number }}
 */
function computePolygonCentroid(pts, fallbackX, fallbackY) {
  const n = pts.length;
  if (n < 3) return { x: fallbackX, y: fallbackY };
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i += 1) {
    const a = /** @type {{ x: number, y: number }} */ (pts[i]);
    const b = /** @type {{ x: number, y: number }} */ (pts[(i + 1) % n]);
    const cross = a.x * b.y - b.x * a.y;
    area2 += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  if (Math.abs(area2) < 1e-3) {
    let sx = 0;
    let sy = 0;
    for (const p of pts) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / n, y: sy / n };
  }
  return { x: cx / (3 * area2), y: cy / (3 * area2) };
}

/**
 * Converts a convex polygon directly into a crisp closed linear SVG `<path>` (used at `t = 0`
 * when squeezed bubbles press 100% flush wall-to-wall with zero corner notches or seams).
 * @param {readonly { x: number, y: number }[]} pts
 */
function polygonToLinearPath(pts) {
  if (pts.length < 3) return "";
  return `${pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ")} Z`;
}

/**
 * Computes a single closed soft-body bubble contour pressed elastically against both neighboring
 * spheres (symmetric directional support-function Voronoi cuts) AND all 4 rectangular glass
 * drawer walls. At `t = 0`, `gap <= 0` and `filletR = 0` produce 100% flush zero-gap contact;
 * as `t -> 1`, corners smoothly fillet and separate into exact `All lines` round pebbles.
 * @param {number} index
 * @param {readonly { cx: number, cy: number, rx: number, ry: number }[]} nodes
 * @param {{ left: number, right: number, top: number, bottom: number }} bounds
 * @param {number} gap
 * @param {number} filletR
 * @param {number} [mergeDist]
 */
function computeSoftDrawerBubble(index, nodes, bounds, gap, filletR, mergeDist = 2.0) {
  const me = nodes[index];
  if (me === undefined) {
    return { poly: [], pathD: "", centX: 0, centY: 0, minX: 0, maxX: 0, minY: 0, maxY: 0 };
  }
  let poly = buildEllipsePolygon(me.cx, me.cy, me.rx, me.ry, 56);

  // 1. Elastic neighbor contact half-planes (mathematically symmetric: cut_ij + cut_ji === d - gap)
  for (let j = 0; j < nodes.length; j += 1) {
    if (j === index) continue;
    const other = /** @type {{ cx: number, cy: number, rx: number, ry: number }} */ (nodes[j]);
    const dx = other.cx - me.cx;
    const dy = other.cy - me.cy;
    const rawD = Math.hypot(dx, dy);
    const d = Math.max(1e-3, rawD);
    const nx = rawD > 1e-3 ? dx / d : index < j ? 1 : -1;
    const ny = rawD > 1e-3 ? dy / d : 0;
    const dirR1 = Math.hypot(me.rx * nx, me.ry * ny);
    const dirR2 = Math.hypot(other.rx * nx, other.ry * ny);
    if (rawD >= dirR1 + dirR2 + Math.max(0, gap)) continue;
    const share = dirR1 / Math.max(1e-3, dirR1 + dirR2);
    const effGap = gap < 0 ? gap : Math.min(gap, d * 0.25);
    const cut = Math.max(4, d * share - effGap * 0.5);
    const next = clipPolygonHalfPlane(poly, me.cx, me.cy, nx, ny, cut);
    if (next.length >= 3) poly = next;
  }

  // 2. Elastic glass drawer wall half-planes
  const cLeft = clipPolygonHalfPlane(poly, me.cx, me.cy, -1, 0, Math.max(4, me.cx - bounds.left));
  if (cLeft.length >= 3) poly = cLeft;
  const cRight = clipPolygonHalfPlane(poly, me.cx, me.cy, 1, 0, Math.max(4, bounds.right - me.cx));
  if (cRight.length >= 3) poly = cRight;
  const cTop = clipPolygonHalfPlane(poly, me.cx, me.cy, 0, -1, Math.max(4, me.cy - bounds.top));
  if (cTop.length >= 3) poly = cTop;
  const cBot = clipPolygonHalfPlane(poly, me.cx, me.cy, 0, 1, Math.max(4, bounds.bottom - me.cy));
  if (cBot.length >= 3) poly = cBot;

  poly = mergeCloseVertices(poly, mergeDist);
  const cent = computePolygonCentroid(poly, me.cx, me.cy);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) {
    minX = bounds.left;
    maxX = bounds.right;
    minY = bounds.top;
    maxY = bounds.bottom;
  }

  const pathD = filletR <= 0.25 ? polygonToLinearPath(poly) : polygonToFilletedPath(poly, filletR);

  return {
    poly,
    pathD,
    centX: cent.x,
    centY: cent.y,
    minX,
    maxX,
    minY,
    maxY,
  };
}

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
 * Computes canonical 1:1 sphere diameters matching `All lines` relative proportions, plus
 * zero-gap wall-flush Voronoi squeeze coordinates at rest (`56px` left strip) and relaxed
 * non-overlapping `All lines` circular coordinates when expanded (`254px` rectangular drawer).
 * @param {RailLineEntry[]} ordered
 * @param {string} currentLine
 * @param {number} availH
 */
function computeDrawerSphereLayout(ordered, currentLine, availH) {
  const n = ordered.length;
  const drawerRestW = 56;
  const drawerPeekW = 254;
  const restWallPad = 0;
  const restGap = 0;
  const safeH = Math.max(360, availH);

  // 1. Canonical 1:1 sphere diameters (exact relative proportion preserved from All lines)
  const rawDs = ordered.map((entry) => {
    const seats = Math.max(0, entry.seatCount);
    const isCur = entry.line === currentLine;
    const base = 86 + Math.min(46, Math.log2(1 + seats) * 11.2) + (isCur ? 8 : 0);
    return Math.round(Math.min(138, base));
  });
  const sumD = rawDs.reduce((a, b) => a + b, 0);
  const globalFactor =
    n <= 8 && sumD > 0 ? Math.max(0.84, Math.min(1.0, (safeH * 1.04) / sumD)) : 0.9;
  const diameters = rawDs.map((d) => Math.max(76, Math.min(132, Math.round(d * globalFactor))));

  // 2. Squeezed rest slots inside 56px chamber:
  //    100% flush edge-to-edge (`restWallPad = 0`, `restGap = 0`), filling the full vertical column!
  const weights = diameters.map((d) => (d / 2) ** 1.45);
  const totalW = weights.reduce((a, b) => a + b, 0) || 1;
  const innerAvailH = Math.max(120, safeH - restWallPad * 2);

  /** @type {number[]} */
  const slotHeights = [];
  if (n <= 8) {
    for (let i = 0; i < n; i += 1) {
      const d = diameters[i] ?? 96;
      const rawH = ((weights[i] ?? 1) / totalW) * innerAvailH;
      slotHeights.push(Math.max(54, Math.min(rawH, d * 1.62)));
    }
    // Re-normalize when under total height only if n >= 4 so full height stays flush top-to-bottom
    const sumH = slotHeights.reduce((a, b) => a + b, 0);
    if (n >= 4 && sumH > 0 && Math.abs(sumH - innerAvailH) > 1) {
      const k = innerAvailH / sumH;
      for (let i = 0; i < n; i += 1) slotHeights[i] = (slotHeights[i] ?? 90) * k;
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      const d = diameters[i] ?? 92;
      slotHeights.push(Math.max(64, Math.round(d * 0.92)));
    }
  }

  const totalRestContentH = slotHeights.reduce((a, b) => a + b, 0);
  const restStageH = n <= 8 ? safeH : Math.ceil(Math.max(safeH, totalRestContentH));
  let cursorY =
    n <= 8 && totalRestContentH < innerAvailH - 1 ? (innerAvailH - totalRestContentH) * 0.5 : 0;

  // Alternating horizontal stagger (~10.5px off center inside 56px) creates organic alternating
  // Voronoi contact angles between flush squeezed spheres instead of flat horizontal dividers.
  const staggerX = Math.min(11, Math.max(8, drawerRestW * 0.19));

  /** @type {{
   *   d: number,
   *   r: number,
   *   slotH: number,
   *   restCx: number,
   *   restCy: number,
   *   restRx: number,
   *   restRy: number,
   *   peekCx: number,
   *   peekCy: number,
   * }[]} */
  const placements = [];

  for (let i = 0; i < n; i += 1) {
    const d = diameters[i] ?? 96;
    const r = d / 2;
    const slotH = slotHeights[i] ?? 90;
    const restCy = cursorY + slotH * 0.5;
    cursorY += slotH + restGap;
    const restCx = drawerRestW * 0.5 + (i % 2 === 0 ? -staggerX : staggerX);
    // Generous elastic bulge at rest (`t = 0`) cleanly fills every clipped wall/seam corner
    // with ZERO gaps and ZERO notches, then smoothly relaxes back to exact 1:1 `r` as t -> 1.
    const restRx = Math.max(r * 1.6, 82);
    const restRy = Math.max(r * 1.3, slotH * 0.92);
    placements.push({
      d,
      r,
      slotH,
      restCx,
      restCy,
      restRx,
      restRy,
      peekCx: drawerPeekW * 0.5,
      peekCy: restCy,
    });
  }

  // 3. Expanded blooming layout inside 254px translucent frosted drawer:
  //    Y-anchored directly to each sphere's collapsed `restCy` so hovering a top/bottom line
  //    NEVER makes the target run away under the pointer and fills the full drawer evenly!
  const edgePad = 10;
  const minGap = SOFT_COSMOS_CONFIG.GAP;
  /** @type {{ x: number, y: number, r: number, targetY: number }[]} */
  const placedPeek = [];
  for (let i = 0; i < n; i += 1) {
    const p = placements[i];
    if (p === undefined) continue;
    const r = p.r;
    const cx = i % 2 === 0 ? edgePad + r : drawerPeekW - edgePad - r;
    const minY = edgePad + r;
    const maxY = Math.max(minY, safeH - edgePad - r);
    const anchoredY = n <= 8 ? Math.max(minY, Math.min(maxY, p.restCy)) : Math.max(minY, p.restCy);
    placedPeek.push({ x: cx, y: anchoredY, r, targetY: anchoredY });
  }

  // Minimal symmetric vertical separation only where two circles would actually touch
  for (let iter = 0; iter < 14; iter += 1) {
    for (let i = 0; i < placedPeek.length; i += 1) {
      const a = placedPeek[i];
      if (a === undefined) continue;
      for (let j = i + 1; j < placedPeek.length; j += 1) {
        const b = placedPeek[j];
        if (b === undefined) continue;
        const dx = b.x - a.x;
        const minDist = a.r + b.r + minGap;
        if (Math.abs(dx) >= minDist) continue;
        const reqDy = Math.sqrt(Math.max(0, minDist * minDist - dx * dx));
        const curDy = b.y - a.y;
        if (curDy < reqDy) {
          const push = (reqDy - curDy) * 0.52;
          a.y -= push;
          b.y += push;
        }
      }
    }
    for (const c of placedPeek) {
      const minY = edgePad + c.r;
      if (n <= 8) {
        const maxY = Math.max(minY, safeH - edgePad - c.r);
        c.y = Math.max(minY, Math.min(maxY, c.y));
      } else {
        c.y = Math.max(minY, c.y);
      }
    }
  }

  let maxPeekTotalBot = safeH;
  for (let i = 0; i < n; i += 1) {
    const p = placements[i];
    const pk = placedPeek[i];
    if (p === undefined || pk === undefined) continue;
    p.peekCx = pk.x;
    p.peekCy = pk.y;
    maxPeekTotalBot = Math.max(maxPeekTotalBot, p.peekCy + p.r + edgePad + 4);
  }

  return {
    drawerRestW,
    drawerPeekW,
    restStageH,
    peekStageH: Math.ceil(maxPeekTotalBot),
    placements,
  };
}

/**
 * Appends the EXACT same single-clip 5-layer luminous Morandi frosted-grain gradient stack
 * used by `All lines` (`constellation.js`: `PEBBLE_LIGHT_VARIANTS` + `fillA/fillMid/fillB` +
 * `bloom` + `depth` + `mist` + `<clipPath>`). Zero white stroke, zero invented border system!
 * @param {Document} doc
 * @param {SVGElement} defs
 * @param {RailLineEntry} entry
 * @param {number} idx
 */
function appendAllLinesPebbleDefs(doc, defs, entry, idx) {
  const hue = hueOf(entry.hueKey);
  const lv = /** @type {(typeof PEBBLE_LIGHT_VARIANTS)[number]} */ (
    PEBBLE_LIGHT_VARIANTS[idx % PEBBLE_LIGHT_VARIANTS.length]
  );
  const uid = `lr-p-${idx}-${entry.hueKey}`;

  const pGrad = svgEl(doc, "linearGradient", {
    id: `${uid}-grad`,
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
    id: `${uid}-bloom`,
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
    id: `${uid}-depth`,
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
    id: `${uid}-mist`,
    cx: lv.mx,
    cy: lv.my,
    r: "60%",
  });
  pMist.append(
    svgEl(doc, "stop", { offset: "0%", "stop-color": hue.mist, "stop-opacity": "0.78" }),
    svgEl(doc, "stop", { offset: "54%", "stop-color": hue.fillA, "stop-opacity": "0.24" }),
    svgEl(doc, "stop", { offset: "100%", "stop-color": hue.fillA, "stop-opacity": "0" }),
  );

  const clip = svgEl(doc, "clipPath", { id: `${uid}-clip` });
  const clipPathEl = svgEl(doc, "path", {});
  clip.append(clipPathEl);

  defs.append(pGrad, pBloom, pDepth, pMist, clip);
  return { uid, clipPathEl };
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
 *   progress: number,
 *   targetProgress: number,
 *   animRaf: number | null,
 *   openTimer: ReturnType<typeof setTimeout> | null,
 *   closeTimer: ReturnType<typeof setTimeout> | null,
 *   scrollTop: number,
 *   boundPeekListeners: boolean,
 *   renderFrame: ((t: number, animateBus?: boolean) => void) | null,
 *   recalcBus: (() => void) | null,
 *   onClearHover: (() => void) | null,
 *   resizeObs: ResizeObserver | null,
 *   lastLayout: ReturnType<typeof computeDrawerSphereLayout> | null,
 *   lastStageEl: HTMLElement | null,
 *   lineOrder: string[],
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
    if (rt.animRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rt.animRaf);
      rt.animRaf = null;
    }
    rt.isPeeking = false;
    rt.progress = 0;
    rt.targetProgress = 0;
    rt.lastHovered = null;
    rt.onClearHover?.();
    rt.renderFrame?.(0, false);
  }
  railEl.classList.remove("is-peek");
}

/**
 * Renders the Full-Height Rectangular Frosted Glass Drawer with Real-Time Soft-Body Line Spheres:
 * - Rest (`56px` glass container): every sphere keeps its full relative volume/area and is
 *   physically SQUEEZED into a continuous closed Power-Voronoi soft membrane conforming to the
 *   drawer walls and adjacent spheres (zero clipping, unbroken rims and dashed working rings).
 * - Hover peek (`254px` glass container): smooth 60fps rAF expansion where drawer walls and
 *   soft-body membranes move in exact lockstep until every sphere blooms back into a round 1:1 orb.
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
      progress: 0,
      targetProgress: 0,
      animRaf: null,
      openTimer: null,
      closeTimer: null,
      scrollTop: 0,
      boundPeekListeners: false,
      renderFrame: null,
      recalcBus: null,
      onClearHover: null,
      resizeObs: null,
      lastLayout: null,
      lastStageEl: null,
      lineOrder: [],
    };
    railRuntimeMap.set(railEl, rt);
  }

  const runtime = rt;

  const animateToProgress = (/** @type {number} */ target) => {
    runtime.targetProgress = target;
    if (runtime.animRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(runtime.animRaf);
      runtime.animRaf = null;
    }
    if (
      prefersReducedMotion() ||
      typeof requestAnimationFrame !== "function" ||
      Math.abs(runtime.progress - target) < 0.002
    ) {
      runtime.progress = target;
      runtime.renderFrame?.(target, false);
      return;
    }
    const startVal = runtime.progress;
    const delta = target - startVal;
    const dur = Math.max(120, Math.round(DRAWER_TRANSITION_MS * Math.abs(delta)));
    const t0 = performance.now();
    const step = (/** @type {number} */ now) => {
      const u = clamp01((now - t0) / dur);
      // Crisp elastic ease-out matching Batolin's cubic-bezier(0.22, 1, 0.36, 1)
      const eased = 1 - (1 - u) ** 3.2;
      runtime.progress = startVal + delta * eased;
      runtime.renderFrame?.(runtime.progress, false);
      if (u < 1) {
        runtime.animRaf = requestAnimationFrame(step);
      } else {
        runtime.animRaf = null;
        runtime.progress = target;
        runtime.renderFrame?.(target, false);
      }
    };
    runtime.animRaf = requestAnimationFrame(step);
  };

  const setPeeking = (/** @type {boolean} */ on) => {
    if (runtime.openTimer !== null) {
      clearTimeout(runtime.openTimer);
      runtime.openTimer = null;
    }
    if (runtime.closeTimer !== null) {
      clearTimeout(runtime.closeTimer);
      runtime.closeTimer = null;
    }
    if (runtime.isPeeking === on && runtime.targetProgress === (on ? 1 : 0)) return;
    runtime.isPeeking = on;
    railEl.classList.toggle("is-peek", on);
    animateToProgress(on ? 1 : 0);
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
        if (!railEl.hidden) runtime.renderFrame?.(runtime.progress, false);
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

  const orderedAll = [...lines];
  const relSig = orderedAll
    .map((x) => {
      const r = computeLineRelation(currentLine, x.line, resources);
      return `${x.line}:${x.displayName ?? ""}:${x.hueKey}:${x.seatCount}:${x.workingCount}:${x.failedCount}:${x.blockedCount}:${r.devices.join(",")}:${r.quotas.join(",")}:${r.hotQuotas.join(",")}`;
    })
    .join("|");
  const sig = `${getLanguage()}|${currentLine}|softsqueeze|${relSig}`;

  const lineChanged = runtime.lastLine !== currentLine;
  const shouldAnimateBus = Boolean(ctx.animateBus) || lineChanged;

  railEl.hidden = false;
  railEl.classList.toggle("is-many-lines", orderedAll.length >= PIN_SPLIT_THRESHOLD);
  if (railEl.dataset["railSig"] === sig && !ctx.animateBus) {
    return;
  }
  railEl.dataset["railSig"] = sig;
  runtime.lastLine = currentLine;

  const prevScrollEl = railEl.querySelector(".lr-scroll-zone");
  if (prevScrollEl !== null) runtime.scrollTop = prevScrollEl.scrollTop;

  railEl.replaceChildren();

  // 1. Shared SVG fine paper grain defs
  const defsSvg = svgEl(doc, "svg", {
    class: "lr-defs-svg",
    width: 1,
    height: 1,
    "aria-hidden": "true",
    focusable: "false",
  });
  defsSvg.append(buildRailGrainDefs(doc, "lr"));
  railEl.append(defsSvg);

  // 2. Rectangular Frosted Glass Drawer holding All-lines header + soft-body squeezed/blooming bubbles
  const drawer = doc.createElement("div");
  drawer.className = "lr-drawer";

  const head = doc.createElement("div");
  head.className = "lr-head";
  const allBtn = doc.createElement("button");
  allBtn.type = "button";
  allBtn.className = "lr-all-btn";
  allBtn.title = say("rail.allLinesTitle");
  allBtn.setAttribute("aria-label", say("rail.allLinesAria"));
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
  const allLabel = te(doc, "span", say("rail.allLines"), { className: "lr-all-label" });
  const allMeta = te(doc, "span", `${lines.length}`, { className: "lr-all-cnt" });
  allBtn.append(allSvg, allLabel, allMeta);
  allBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setPeeking(false);
    ctx.onHoverLine(null, [], []);
    ctx.onBackToAllLines();
  });
  head.append(allBtn);
  drawer.append(head);

  // 3. Scrollable Soft-Body Chamber + Exterior 90° Orthogonal Blueprint Bus Overlay
  const body = doc.createElement("div");
  body.className = "lr-body";

  const scrollZone = doc.createElement("div");
  scrollZone.className = "lr-scroll-zone";
  const stage = doc.createElement("div");
  stage.className = "lr-orb-stage";

  const bubblesSvg = svgEl(doc, "svg", {
    class: "lr-bubbles-svg",
    "aria-label": say("rail.linesAria"),
  });
  const bubbleDefs = svgEl(doc, "defs", {});
  bubblesSvg.append(bubbleDefs);

  const labelLayer = doc.createElement("div");
  labelLayer.className = "lr-label-layer";
  labelLayer.setAttribute("aria-hidden", "true");

  const busSvg = svgEl(doc, "svg", {
    class: "lr-bus-svg",
    "aria-hidden": "true",
  });

  /** @type {Map<string, SVGElement>} */
  const bubbleElByLine = new Map();
  /** @type {Map<string, LineRelationSummary>} */
  const relByLine = new Map();

  /**
   * @typedef {{
   *   item: RailLineEntry,
   *   isCur: boolean,
   *   g: SVGElement,
   *   clipPathEl: SVGElement,
   *   paintRects: SVGElement[],
   *   hitPath: SVGElement,
   *   curBar: SVGElement | null,
   *   curOrbitArc: SVGElement | null,
   *   labelNode: HTMLDivElement,
   *   compactFace: HTMLSpanElement,
   *   peekFace: HTMLSpanElement,
   *   pip: HTMLSpanElement | null,
   * }} BubbleDomNode
   */

  /** @type {BubbleDomNode[]} */
  const bubbleNodes = [];

  const clearHover = () => {
    const hadHover = runtime.lastHovered !== null;
    runtime.lastHovered = null;
    for (const [ln, pathEl] of runtime.busPaths) {
      pathEl.classList.remove("is-hi", "is-dim");
      const term = busSvg.querySelector(`[data-bus-term="${escAttr(ln)}"]`);
      term?.classList.remove("is-hi", "is-dim");
    }
    ctx.onHoverLine(null, [], []);
    if (hadHover && runtime.progress > 0.7) {
      runtime.renderFrame?.(runtime.progress, false);
    }
  };
  runtime.onClearHover = clearHover;

  /**
   * @param {RailLineEntry} item
   * @param {LineRelationSummary} rel
   * @param {boolean} isCur
   */
  const onEnterTab = (item, rel, isCur) => {
    runtime.lastHovered = item.line;
    if (runtime.progress > 0.7) {
      runtime.renderFrame?.(runtime.progress, false);
    }
    if (!isCur && !runtime.busPaths.has(item.line)) {
      runtime.recalcBus?.();
    }
    for (const [ln, pathEl] of runtime.busPaths) {
      const hit = !isCur && ln === item.line;
      pathEl.classList.toggle("is-hi", hit);
      pathEl.classList.toggle("is-dim", !isCur && !hit);
      const term = busSvg.querySelector(`[data-bus-term="${escAttr(ln)}"]`);
      term?.classList.toggle("is-hi", hit);
      term?.classList.toggle("is-dim", !isCur && !hit);
    }
    ctx.onHoverLine(item.line, isCur ? [] : rel.devices, isCur ? [] : rel.quotas);
  };

  /** @param {RailLineEntry} item */
  const selectLine = (item) => {
    if (item.line === currentLine) return;
    const oldIdx = orderedAll.findIndex((x) => x.line === currentLine);
    const curPos = orderedAll.findIndex((x) => x.line === item.line);
    const dir = oldIdx >= 0 && curPos !== oldIdx ? (curPos > oldIdx ? 1 : -1) : 0;
    clearHover();
    setPeeking(false);
    ctx.onSelectLine(item.line, /** @type {-1 | 0 | 1} */ (dir));
  };

  orderedAll.forEach((item, idx) => {
    const isCur = item.line === currentLine;
    const rel = computeLineRelation(currentLine, item.line, resources);
    relByLine.set(item.line, rel);
    const hasRel = isCur || rel.devices.length > 0 || rel.quotas.length > 0;
    const hue = hueOf(item.hueKey);
    const labelText = visible(item.displayName ?? item.line);
    const { uid, clipPathEl } = appendAllLinesPebbleDefs(doc, bubbleDefs, item, idx);

    // Exact same borderless single-clip frosted-grain pebble surface as All lines (constellation.js)!
    const g = svgEl(doc, "g", {
      class: [
        "lr-item",
        "lr-bubble",
        isCur ? "is-current" : "",
        !hasRel ? "is-unrelated" : "",
        item.workingCount > 0 ? "is-working" : "",
        item.failedCount > 0 ? "has-fail" : item.blockedCount > 0 ? "has-warn" : "",
      ]
        .filter(Boolean)
        .join(" "),
      role: "button",
      tabindex: "0",
      "data-rail-line": item.line,
      "data-rail-hue": item.hueKey,
      "aria-label": labelText,
      "aria-current": isCur ? "true" : "false",
    });
    g.style.setProperty("--lr-accent", hue.orbit);
    g.style.setProperty("--lr-ink", hue.hi);

    if (labelText.length > 14) {
      const titleEl = svgEl(doc, "title", {});
      titleEl.textContent = labelText;
      g.append(titleEl);
    }

    const surfaceGroup = svgEl(doc, "g", {
      class: "c-pebble-surface lr-pebble-surface",
      "clip-path": `url(#${uid}-clip)`,
    });
    const rGrad = svgEl(doc, "rect", { fill: `url(#${uid}-grad)`, class: "c-pebble-fill" });
    const rBloom = svgEl(doc, "rect", { fill: `url(#${uid}-bloom)`, class: "c-pebble-glow" });
    const rDepth = svgEl(doc, "rect", { fill: `url(#${uid}-depth)`, class: "c-pebble-glow" });
    const rMist = svgEl(doc, "rect", { fill: `url(#${uid}-mist)`, class: "c-pebble-glow" });
    const rGrain = svgEl(doc, "rect", { fill: "url(#lr-grain-pat)", class: "c-pebble-grain" });
    const paintRects = [rGrad, rBloom, rDepth, rMist, rGrain];
    surfaceGroup.append(...paintRects);

    // Subtle flush left-edge active bar inside clip at rest (fades out cleanly as drawer expands)
    const curBar = isCur
      ? svgEl(doc, "rect", {
          x: 0,
          width: 3,
          fill: hue.hi,
          class: "lr-cur-bar",
        })
      : null;
    if (curBar !== null) surfaceGroup.append(curBar);

    const hitPath = svgEl(doc, "path", {
      class: "lr-bubble-hit",
    });

    // Subtle All-lines-style open outer orbital crescent for the active line when expanded
    const curOrbitArc = isCur
      ? svgEl(doc, "path", {
          fill: "none",
          stroke: item.failedCount > 0 ? "#dc2626" : hue.hi,
          "stroke-width": 2,
          "stroke-linecap": "round",
          class: "lr-cur-orbit",
        })
      : null;

    g.append(surfaceGroup, hitPath);
    if (curOrbitArc !== null) g.append(curOrbitArc);

    g.addEventListener("pointerenter", () => onEnterTab(item, rel, isCur));
    g.addEventListener("pointerleave", clearHover);
    g.addEventListener("focus", () => onEnterTab(item, rel, isCur));
    g.addEventListener("blur", clearHover);
    g.addEventListener("click", (ev) => {
      ev.stopPropagation();
      selectLine(item);
    });
    g.addEventListener("keydown", (ev) => {
      const ke = /** @type {KeyboardEvent} */ (ev);
      if (ke.key === "Enter" || ke.key === " ") {
        ke.preventDefault();
        ke.stopPropagation();
        selectLine(item);
      }
    });

    bubblesSvg.append(g);
    bubbleElByLine.set(item.line, g);

    // Pixel-crisp HTML label overlay locked to this bubble's exact live 2D shoelace centroid
    const labelNode = doc.createElement("div");
    labelNode.className = `lr-label-node${isCur ? " is-current" : ""}`;
    labelNode.style.setProperty("--lr-accent", hue.orbit);
    labelNode.style.setProperty("--lr-ink", hue.hi);

    const compactFace = doc.createElement("span");
    compactFace.className = "lr-compact-face";
    compactFace.append(
      te(doc, "span", compactMonogram(labelText), { className: "lr-mono-code" }),
      te(doc, "span", String(item.seatCount), { className: "lr-mono-cnt" }),
    );
    labelNode.append(compactFace);

    const peekFace = doc.createElement("span");
    peekFace.className = "lr-peek-face";
    peekFace.append(te(doc, "span", labelText, { className: "lr-peek-title" }));

    const statLine =
      item.workingCount > 0
        ? say("rail.seatsBusy", { count: item.seatCount, working: item.workingCount })
        : say("ov.seatsCount", { count: item.seatCount });
    peekFace.append(te(doc, "span", statLine, { className: "lr-peek-sub" }));

    if (item.failedCount > 0 || item.blockedCount > 0) {
      const badge = te(
        doc,
        "span",
        item.failedCount > 0
          ? say("ov.countFailed", { count: item.failedCount })
          : say("ov.countBlocked", { count: item.blockedCount }),
        { className: `lr-orb-badge ${item.failedCount > 0 ? "is-fail" : "is-warn"}` },
      );
      peekFace.append(badge);
    } else if (!isCur && (rel.devices.length > 0 || rel.quotas.length > 0)) {
      const dots = doc.createElement("span");
      dots.className = "lr-peek-dots";
      if (rel.devices.length > 0) {
        const dotD = doc.createElement("i");
        dotD.className = "is-dev";
        dots.append(dotD);
      }
      if (rel.quotas.length > 0) {
        const dotQ = doc.createElement("i");
        dotQ.className = rel.hotQuotas.length > 0 ? "is-hot" : "is-quota";
        dots.append(dotQ);
      }
      peekFace.append(dots);
    }
    labelNode.append(peekFace);
    labelLayer.append(labelNode);

    let pip = null;
    if (item.failedCount > 0 || item.blockedCount > 0) {
      pip = doc.createElement("span");
      pip.className = `lr-spine-pip ${item.failedCount > 0 ? "is-fail" : "is-warn"}`;
      labelLayer.append(pip);
    }

    bubbleNodes.push({
      item,
      isCur,
      g,
      clipPathEl,
      paintRects,
      hitPath,
      curBar,
      curOrbitArc,
      labelNode,
      compactFace,
      peekFace,
      pip,
    });
  });

  stage.append(bubblesSvg, labelLayer);
  scrollZone.append(stage);
  body.append(scrollZone);
  drawer.append(body);
  railEl.append(drawer, busSvg);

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

  /** @type {ReturnType<typeof computeDrawerSphereLayout> | null} */
  let cachedLayout = null;
  let cachedLayoutH = -1;

  const ensureLayout = () => {
    const zoneH = Math.round(scrollZone.clientHeight || body.clientHeight || 720);
    if (cachedLayout !== null && Math.abs(zoneH - cachedLayoutH) <= 2) {
      return cachedLayout;
    }
    cachedLayoutH = zoneH;
    cachedLayout = computeDrawerSphereLayout(orderedAll, currentLine, zoneH);
    runtime.lastLayout = cachedLayout;
    runtime.lastStageEl = stage;
    runtime.lineOrder = orderedAll.map((x) => x.line);
    return cachedLayout;
  };

  // Layout converged 90° orthogonal blueprint bus lanes right outside `.lr-drawer`'s right edge!
  const layoutBus = (/** @type {boolean} */ animateDraw = false) => {
    syncScrollFade();
    const railRect = railEl.getBoundingClientRect();
    const drawerRect = drawer.getBoundingClientRect();
    const curBubble = bubbleElByLine.get(currentLine);
    if (curBubble === undefined || railRect.height <= 0) return;

    const curRect = curBubble.getBoundingClientRect();
    const curY = curRect.top - railRect.top + curRect.height / 2;
    const drawerEdgeX = drawerRect.right - railRect.left + 1;

    busSvg.replaceChildren();
    runtime.busPaths.clear();

    const trackW = Math.max(Math.ceil(drawerEdgeX + 26), Math.round(railRect.width));
    const trackH = Math.max(60, Math.round(railRect.height));
    busSvg.setAttribute("viewBox", `0 0 ${trackW} ${trackH}`);

    const scrollRect = scrollZone.getBoundingClientRect();
    const isScrollOverflow = scrollZone.scrollHeight > scrollZone.clientHeight + 2;

    /** @type {{ line: string, y: number, rightX: number, dist: number, priority: number, offTop: boolean, offBottom: boolean, rel: LineRelationSummary }[]} */
    const candidates = [];
    for (const item of orderedAll) {
      if (item.line === currentLine) continue;
      const rel = relByLine.get(item.line);
      if (rel === undefined || (rel.devices.length === 0 && rel.quotas.length === 0)) continue;
      const b = bubbleElByLine.get(item.line);
      if (b === undefined) continue;
      const br = b.getBoundingClientRect();
      const offTop = isScrollOverflow && br.bottom < scrollRect.top + 8;
      const offBottom = isScrollOverflow && br.top > scrollRect.bottom - 8;
      const rawY = br.top - railRect.top + br.height / 2;
      const clampedY = offTop
        ? scrollRect.top - railRect.top + 6
        : offBottom
          ? scrollRect.bottom - railRect.top - 6
          : rawY;
      const priority =
        (item.line === runtime.lastHovered ? 100 : 0) +
        (rel.hotQuotas.length > 0 ? 40 : 0) +
        (item.failedCount > 0 ? 25 : item.blockedCount > 0 ? 15 : 0) +
        rel.devices.length * 6 +
        rel.quotas.length * 3;
      candidates.push({
        line: item.line,
        y: clampedY,
        rightX: drawerEdgeX,
        dist: Math.abs(clampedY - curY),
        priority,
        offTop,
        offBottom,
        rel,
      });
    }

    const maxLanes =
      orderedAll.length >= PIN_SPLIT_THRESHOLD || isScrollOverflow
        ? MAX_OVERFLOW_BUS_LANES
        : MAX_REST_BUS_LANES;
    const selected = [...candidates]
      .sort((a, b) => b.priority - a.priority || a.dist - b.dist)
      .slice(0, maxLanes)
      .sort((a, b) => a.dist - b.dist);

    const reduced = prefersReducedMotion();

    if (selected.length > 0) {
      busSvg.append(
        svgEl(doc, "rect", {
          x: drawerEdgeX - 1.5,
          y: curY - 2,
          width: 4,
          height: 4,
          rx: 0.6,
          class: "lr-bus-origin",
        }),
      );
    }

    const baseLaneX = drawerEdgeX + 6;
    selected.forEach((t, i) => {
      const laneX = baseLaneX + (i % 4) * 4.2;
      const endX = t.offTop || t.offBottom ? laneX : t.rightX;
      const d = buildOrthogonalBusD(drawerEdgeX, endX, curY, t.y, laneX);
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

  /**
   * Renders one exact 60fps contact-driven soft-body frame for drawer width `curW ∈ [56, 254]`:
   * ZERO pre-baked deformation — each sphere stays stationary & 100% round until the moving right
   * glass wall (`curW`) or a pushed neighbor actually touches it, and only bulges vertically once
   * genuinely trapped between `x = 0` and `x = curW < 2 * r_i`!
   * @param {number} rawT
   * @param {boolean} [animateBusDraw]
   */
  const renderFrame = (rawT, animateBusDraw = false) => {
    const t = clamp01(rawT);
    const layout = ensureLayout();
    const curW = lerp(layout.drawerRestW, layout.drawerPeekW, t);
    const curStageH = lerp(layout.restStageH, layout.peekStageH, t);

    drawer.style.width = `${curW.toFixed(1)}px`;
    railEl.style.width = `${(curW + 26).toFixed(1)}px`;
    stage.style.height = `${Math.round(curStageH)}px`;
    bubblesSvg.setAttribute("viewBox", `0 0 ${curW.toFixed(1)} ${curStageH.toFixed(1)}`);
    bubblesSvg.style.width = `${curW.toFixed(1)}px`;
    bubblesSvg.style.height = `${Math.round(curStageH)}px`;

    // Real physical drawer walls (0..curW): spheres at peekCx are naturally 10px inside when open,
    // so walls never touch or deform any sphere until `curW` physically sweeps onto it!
    const bounds = {
      left: 0,
      right: curW,
      top: 0,
      bottom: curStageH,
    };

    const hoverFactor = t > 0.72 ? (t - 0.72) / 0.28 : 0;

    /** @type {{ cx: number, cy: number, rx: number, ry: number, pinch: number, r: number }[]} */
    const liveNodes = layout.placements.map((p, idx) => {
      const node = bubbleNodes[idx];
      const hoverBump =
        node !== undefined && runtime.lastHovered === node.item.line ? 3.5 * hoverFactor : 0;
      const r = p.r + hoverBump;
      const diam = r * 2;

      let cx = p.peekCx;
      let cy = p.peekCy;
      let pinch = 0;

      if (curW < p.peekCx + r) {
        if (curW >= diam) {
          // Right glass wall is pushing this sphere leftward, not yet trapped against x = 0 -> pure round!
          cx = Math.max(r, curW - r);
        } else {
          // Physically trapped between x = 0 and x = curW (< 2*r): real compression begins!
          pinch = clamp01((diam - curW) / Math.max(1, diam - layout.drawerRestW));
          cx = lerp(r, p.restCx, pinch);
          cy = lerp(p.peekCy, p.restCy, pinch);
        }
      }

      return {
        cx,
        cy,
        rx: pinch <= 0.001 ? r : lerp(r, p.restRx, pinch),
        ry: pinch <= 0.001 ? r : lerp(r, p.restRy, pinch),
        pinch,
        r,
      };
    });

    for (let i = 0; i < bubbleNodes.length; i += 1) {
      const bn = bubbleNodes[i];
      const pl = layout.placements[i];
      const ln = liveNodes[i];
      if (bn === undefined || pl === undefined || ln === undefined) continue;

      const pinch = ln.pinch;
      const filletR = pinch > 0.92 ? 0 : SOFT_COSMOS_CONFIG.FILLET_MAX * (1 - pinch ** 1.8);
      const gap = pinch > 0.01 ? lerp(2.0, -0.7, pinch ** 1.15) : 2.0;
      const mergeDist = lerp(SOFT_COSMOS_CONFIG.MERGE_DIST, 6.5, pinch);

      const res = computeSoftDrawerBubble(i, liveNodes, bounds, gap, filletR, mergeDist);

      bn.clipPathEl.setAttribute("d", res.pathD);
      bn.hitPath.setAttribute("d", res.pathD);

      const bx = res.minX;
      const by = res.minY;
      const bw = Math.max(1, res.maxX - res.minX);
      const bh = Math.max(1, res.maxY - res.minY);
      const xStr = bx.toFixed(1);
      const yStr = by.toFixed(1);
      const wStr = bw.toFixed(1);
      const hStr = bh.toFixed(1);
      for (const rect of bn.paintRects) {
        rect.setAttribute("x", xStr);
        rect.setAttribute("y", yStr);
        rect.setAttribute("width", wStr);
        rect.setAttribute("height", hStr);
      }

      // Label visibility follows each bubble's actual live width (not a fake global timer!)
      const compactOp = clamp01((78 - bw) / 14);
      const peekOp = clamp01((bw - 76) / 18);
      const peekScale = 0.88 + 0.12 * peekOp;

      if (bn.curBar !== null) {
        if (compactOp > 0.01) {
          bn.curBar.style.display = "";
          bn.curBar.setAttribute("y", yStr);
          bn.curBar.setAttribute("height", hStr);
          bn.curBar.setAttribute("opacity", compactOp.toFixed(3));
        } else {
          bn.curBar.style.display = "none";
        }
      }

      if (bn.curOrbitArc !== null) {
        const orbitOp = clamp01((curW - (pl.peekCx + pl.r) + 12) / 16) * clamp01((t - 0.8) / 0.2);
        if (orbitOp > 0.01) {
          bn.curOrbitArc.style.display = "";
          const arcR = pl.r + 5;
          const a0 = -Math.PI * 0.68;
          const a1 = -Math.PI * 0.1;
          const x0 = res.centX + Math.cos(a0) * arcR;
          const y0 = res.centY + Math.sin(a0) * arcR;
          const x1 = res.centX + Math.cos(a1) * arcR;
          const y1 = res.centY + Math.sin(a1) * arcR;
          bn.curOrbitArc.setAttribute(
            "d",
            `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${arcR.toFixed(1)} ${arcR.toFixed(1)} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`,
          );
          bn.curOrbitArc.setAttribute("opacity", (orbitOp * 0.92).toFixed(3));
        } else {
          bn.curOrbitArc.style.display = "none";
        }
      }

      bn.labelNode.style.transform = `translate3d(${res.centX.toFixed(1)}px, ${res.centY.toFixed(1)}px, 0) translate(-50%, -50%)`;
      bn.compactFace.style.opacity = compactOp.toFixed(3);
      bn.peekFace.style.opacity = peekOp.toFixed(3);
      bn.peekFace.style.transform = `translate(-50%, -50%) scale(${peekScale.toFixed(3)})`;
      const availLabelW = Math.max(38, Math.round(bw - 14));
      bn.peekFace.style.width = `${availLabelW}px`;

      if (bn.pip !== null) {
        const pipX = Math.max(res.minX + 10, res.maxX - 11);
        const pipY = Math.min(res.centY - 12, res.minY + 14);
        bn.pip.style.transform = `translate3d(${pipX.toFixed(1)}px, ${Math.max(res.minY + 8, pipY).toFixed(1)}px, 0)`;
        bn.pip.style.opacity = compactOp.toFixed(3);
      }
    }

    layoutBus(animateBusDraw);
  };

  runtime.renderFrame = renderFrame;
  runtime.recalcBus = () => layoutBus(false);

  scrollZone.addEventListener(
    "scroll",
    () => {
      runtime.scrollTop = scrollZone.scrollTop;
      layoutBus(false);
    },
    { passive: true },
  );

  // Synchronous initial paint so FLIP capture and first frame have exact squeezed geometry immediately
  renderFrame(runtime.progress, false);
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => renderFrame(runtime.progress, shouldAnimateBus));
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
      constViewEl.querySelector(`.c-pebble-surface[data-pebble-surface="${escAttr(line)}"]`) ?? el;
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
 * Snapshots live screen positions, hues, and soft-body Voronoi rest geometry of `#line-rail`.
 * @param {HTMLElement | null} railEl
 * @returns {Map<string, CapturedLineShape>}
 */
export function captureRailOrbs(railEl) {
  /** @type {Map<string, CapturedLineShape>} */
  const out = new Map();
  if (railEl === null || railEl.hidden) return out;
  const railRect = railEl.getBoundingClientRect();
  const rt = railRuntimeMap.get(railEl);
  const stageRect = rt?.lastStageEl?.getBoundingClientRect() ?? null;
  const layout = rt?.lastLayout ?? null;
  const railStage =
    stageRect !== null && layout !== null
      ? {
          left: stageRect.left,
          top: stageRect.top,
          w: layout.drawerRestW,
          h: Math.max(120, stageRect.height || layout.restStageH),
        }
      : undefined;

  const items = railEl.querySelectorAll(".lr-item[data-rail-line]");
  for (const el of items) {
    const line = el.getAttribute("data-rail-line");
    if (!line) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.bottom < railRect.top || r.top > railRect.bottom) continue;
    const hk = /** @type {keyof typeof MORANDI_HUES} */ (el.getAttribute("data-rail-hue") ?? "sky");
    const idx = rt !== undefined ? rt.lineOrder.indexOf(line) : -1;
    const pl = idx >= 0 && layout !== null ? layout.placements[idx] : undefined;
    out.set(line, {
      line,
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
      r: pl !== undefined ? pl.r : Math.min(r.width, r.height) / 2,
      shape: "strip",
      hueKey: Object.hasOwn(MORANDI_HUES, hk) ? hk : "sky",
      ...(idx >= 0 ? { idx } : {}),
      ...(pl !== undefined
        ? {
            softRest: {
              restCx: pl.restCx,
              restCy: pl.restCy,
              restRx: pl.restRx,
              restRy: pl.restRy,
              r: pl.r,
            },
          }
        : {}),
      ...(railStage !== undefined ? { railStage } : {}),
    });
  }
  return out;
}

/**
 * Builds a pure circular wash element for the clicked Line's radial expansion pulse.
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
 * Runs 60fps pure-sphere-to-Voronoi SVG flight between `All lines` and `#line-rail`:
 * - Spheres stay 100% pure round 1:1 borderless frosted-grain spheres across the canvas (ZERO capsules!).
 * - Only upon reaching the left 56px container wall do they seamlessly flatten along live Voronoi
 *   contact seams directly into `#line-rail`'s flush squeezed geometry (and reverse cleanly on exit).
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
    typeof requestAnimationFrame !== "function" ||
    fromOrbs.size === 0 ||
    toOrbs.size === 0
  ) {
    return () => {};
  }

  /** @type {Animation[]} */
  const anims = [];
  /** @type {number | null} */
  let rafId = null;
  let cleaned = false;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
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
  const vw = Math.max(1, Math.round(stageRect.width || 1440));
  const vh = Math.max(1, Math.round(stageRect.height || 900));

  if (!toConstellation) {
    railEl?.classList.add("is-flight-landing", "is-rail-sweeping");
    const chosenFrom = activeLine !== null ? fromOrbs.get(activeLine) : undefined;
    if (chosenFrom !== undefined && typeof flightLayerEl.animate === "function") {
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
            { transform: "scale(1)", opacity: 0.44 },
            { transform: "scale(4.2)", opacity: 0.2, offset: 0.42 },
            { transform: "scale(10)", opacity: 0 },
          ],
          { duration: 520, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "forwards" },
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
            { transform: "scale(1)", opacity: 0.68 },
            { transform: "scale(2.6)", opacity: 0.28, offset: 0.5 },
            { transform: "scale(4.8)", opacity: 0 },
          ],
          { duration: 480, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "forwards" },
        ),
      );
    }
    if (scanBeamEl !== null && typeof scanBeamEl.animate === "function") {
      anims.push(
        scanBeamEl.animate(
          [
            { opacity: 0, transform: "translateX(0px)" },
            { opacity: 0.85, transform: "translateX(24px)", offset: 0.32 },
            { opacity: 0.45, transform: "translateX(64px)", offset: 0.78 },
            { opacity: 0, transform: "translateX(90px)" },
          ],
          { duration: 450, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        ),
      );
    }
  } else {
    constViewEl?.classList.add("is-flight-landing");
    if (scanBeamEl !== null && typeof scanBeamEl.animate === "function") {
      anims.push(
        scanBeamEl.animate(
          [
            { opacity: 0, transform: "translateX(72px)" },
            { opacity: 0.8, transform: "translateX(40px)", offset: 0.3 },
            { opacity: 0.45, transform: "translateX(6px)", offset: 0.78 },
            { opacity: 0, transform: "translateX(-8px)" },
          ],
          { duration: 360, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        ),
      );
    }
  }

  const pairs = [...toOrbs.values()]
    .map((to) => ({ from: fromOrbs.get(to.line), to }))
    .filter((p) => p.from !== undefined)
    .sort((a, b) => (a.to.idx ?? 0) - (b.to.idx ?? 0) || a.to.y - b.to.y);

  if (pairs.length === 0) {
    cleanup();
    return () => {};
  }

  // Locate the left glass chamber bounds from either the destination or source rail snapshot
  const railSample = pairs.find((p) => (toConstellation ? p.from?.railStage : p.to.railStage));
  const rawRailStage = toConstellation ? railSample?.from?.railStage : railSample?.to.railStage;
  const railBounds =
    rawRailStage !== undefined
      ? {
          left: rawRailStage.left - ox0,
          top: rawRailStage.top - oy0,
          w: rawRailStage.w,
          h: rawRailStage.h,
        }
      : { left: 0, top: 95, w: 56, h: Math.max(360, vh - 140) };

  // Build unified borderless All-lines SVG layer for the flying soft spheres (zero capsules!)
  const svg = svgEl(doc, "svg", {
    class: "sf-soft-svg",
    viewBox: `0 0 ${vw} ${vh}`,
    "aria-hidden": "true",
  });
  const defs = buildRailGrainDefs(doc, "sf");
  svg.append(defs);

  /** @type {{
   *   clipPathEl: SVGElement,
   *   paintRects: SVGElement[],
   *   x: number,
   *   y: number,
   *   r: number,
   *   touched: boolean,
   *   fromX: number,
   *   fromY: number,
   *   fromR: number,
   *   toX: number,
   *   toY: number,
   *   toR: number,
   *   restCx: number,
   *   restCy: number,
   *   restRx: number,
   *   restRy: number,
   * }[]} */
  const flyers = [];

  pairs.forEach((p, i) => {
    const from = /** @type {CapturedLineShape} */ (p.from);
    const to = p.to;
    const hueKey = to.hueKey;
    const hue = hueOf(hueKey);
    const lv = /** @type {(typeof PEBBLE_LIGHT_VARIANTS)[number]} */ (
      PEBBLE_LIGHT_VARIANTS[(to.idx ?? from.idx ?? i) % PEBBLE_LIGHT_VARIANTS.length]
    );
    const uid = `sf-p-${i}`;

    const pGrad = svgEl(doc, "linearGradient", {
      id: `${uid}-grad`,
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
      id: `${uid}-bloom`,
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
      id: `${uid}-depth`,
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
      id: `${uid}-mist`,
      cx: lv.mx,
      cy: lv.my,
      r: "60%",
    });
    pMist.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": hue.mist, "stop-opacity": "0.78" }),
      svgEl(doc, "stop", { offset: "54%", "stop-color": hue.fillA, "stop-opacity": "0.24" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": hue.fillA, "stop-opacity": "0" }),
    );
    const clip = svgEl(doc, "clipPath", { id: `${uid}-clip` });
    const clipPathEl = svgEl(doc, "path", {});
    clip.append(clipPathEl);
    defs.append(pGrad, pBloom, pDepth, pMist, clip);

    const surf = svgEl(doc, "g", {
      class: "c-pebble-surface",
      "clip-path": `url(#${uid}-clip)`,
    });
    const paintRects = [
      svgEl(doc, "rect", { fill: `url(#${uid}-grad)`, class: "c-pebble-fill" }),
      svgEl(doc, "rect", { fill: `url(#${uid}-bloom)`, class: "c-pebble-glow" }),
      svgEl(doc, "rect", { fill: `url(#${uid}-depth)`, class: "c-pebble-glow" }),
      svgEl(doc, "rect", { fill: `url(#${uid}-mist)`, class: "c-pebble-glow" }),
      svgEl(doc, "rect", { fill: "url(#sf-grain-pat)", class: "c-pebble-grain" }),
    ];
    surf.append(...paintRects);
    svg.append(surf);

    const restInfo = toConstellation ? from.softRest : to.softRest;
    const restCx = restInfo?.restCx ?? 28;
    const restCy = restInfo?.restCy ?? Math.max(40, to.cy - oy0 - railBounds.top);
    const fromX =
      toConstellation && restInfo !== undefined ? railBounds.left + restCx : from.cx - ox0;
    const fromY =
      toConstellation && restInfo !== undefined ? railBounds.top + restCy : from.cy - oy0;
    const toX = !toConstellation && restInfo !== undefined ? railBounds.left + restCx : to.cx - ox0;
    const toY = !toConstellation && restInfo !== undefined ? railBounds.top + restCy : to.cy - oy0;
    const initR = toConstellation ? (restInfo?.r ?? from.r) : from.r;

    flyers.push({
      clipPathEl,
      paintRects,
      x: fromX,
      y: fromY,
      r: initR,
      touched: toConstellation,
      fromX,
      fromY,
      fromR: initR,
      toX,
      toY,
      toR: toConstellation ? to.r : (restInfo?.r ?? to.r),
      restCx,
      restCy,
      restRx: restInfo?.restRx ?? Math.max(to.r * 1.5, 76),
      restRy: restInfo?.restRy ?? Math.max(to.r * 1.25, to.h * 0.85),
    });
  });

  flightLayerEl.append(svg);

  // Real contact-driven right-to-left pusher wall simulation (ZERO pre-baked deformation!):
  // - Entering Line: a vertical pusher edge sweeps from right of the rightmost sphere -> x = 56px.
  //   Untouched spheres stay completely still and 100% round until the pusher wall or a pushed
  //   neighbor actually contacts them; they deform strictly at real contact faces and compress
  //   vertically only once trapped between x = 0 and the closing right wall!
  // - Returning to All lines: wall opens left-to-right; spheres un-press organically and glide back.
  const startWallX = toConstellation
    ? railBounds.left + railBounds.w
    : Math.max(...flyers.map((f) => f.fromX + f.fromR)) + 16;
  const endWallX = toConstellation
    ? Math.max(...flyers.map((f) => f.toX + f.toR)) + 24
    : railBounds.left + railBounds.w;
  let prevWallX = startWallX;

  const dur = toConstellation ? 440 : 560;
  const t0 = performance.now();

  const stepPushSimulation = (/** @type {number} */ targetWallX, /** @type {number} */ u) => {
    const substeps = Math.max(2, Math.min(12, Math.ceil(Math.abs(prevWallX - targetWallX) / 14)));
    for (let s = 1; s <= substeps; s += 1) {
      const wX = lerp(prevWallX, targetWallX, s / substeps);
      const availW = Math.max(railBounds.w, wX - railBounds.left);

      // 1. Right pusher wall contact pushes spheres leftward ONLY when wX actually hits them!
      for (const b of flyers) {
        if (b.x + b.r > wX) {
          b.touched = true;
          b.x = Math.min(b.x, wX - b.r);
        }
      }

      // 2. Domino pairwise contact collision (spheres pushed from right shove left neighbors — ZERO overlap!)
      const chamberPack = clamp01((150 - availW) / Math.max(1, 150 - railBounds.w));
      for (let it = 0; it < 3; it += 1) {
        for (let i = 0; i < flyers.length; i += 1) {
          const a = flyers[i];
          if (a === undefined) continue;
          for (let j = i + 1; j < flyers.length; j += 1) {
            const b = flyers[j];
            if (b === undefined) continue;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const dist = Math.hypot(dx, dy);
            const minDist = (a.r + b.r - 3) * (1 - chamberPack * 0.65);
            if (dist >= minDist) continue;
            if (a.touched || b.touched) {
              a.touched = true;
              b.touched = true;
            } else {
              continue;
            }
            const dSafe = Math.max(0.5, dist);
            const nx = dist > 0.5 ? dx / dSafe : 0;
            const ny = dist > 0.5 ? dy / dSafe : i < j ? 1 : -1;
            const pen = minDist - dist;
            // Bias horizontal shove leftward so right-to-left sweeping feels physically weighty
            const aRightOfB = a.x > b.x;
            const wA = aRightOfB ? 0.25 : 0.75;
            const wB = 1 - wA;
            a.x -= nx * pen * wA;
            a.y -= ny * pen * 0.5;
            b.x += nx * pen * wB;
            b.y += ny * pen * 0.5;
          }
        }
      }

      // 3. Left wall stop & gentle vertical slot ordering ONLY after a sphere enters the left zone
      const finalBlend = clamp01((u - 0.82) / 0.18);
      for (const b of flyers) {
        if (!b.touched) continue;
        const targetX = railBounds.left + b.restCx;
        const targetY = railBounds.top + b.restCy;

        // Smoothly match canonical rail radius once swept near the drawer
        if (b.x < railBounds.left + 320) {
          const prox = clamp01((320 - (b.x - railBounds.left)) / 260);
          b.r = lerp(b.r, b.toR, 0.12 + prox * 0.18);
          b.y = lerp(b.y, targetY, 0.08 + prox * 0.22);
        }

        const diam = b.r * 2;
        if (availW >= diam) {
          b.x = Math.max(railBounds.left + b.r, Math.min(wX - b.r, b.x));
        } else {
          const pinch = clamp01((diam - availW) / Math.max(1, diam - railBounds.w));
          const clampedX = Math.max(railBounds.left + b.r * 0.35, Math.min(wX - b.r * 0.35, b.x));
          b.x = lerp(clampedX, targetX, Math.min(1, pinch * 0.4 + finalBlend));
          b.y = lerp(b.y, targetY, Math.min(1, pinch * 0.35 + finalBlend));
        }

        if (finalBlend > 0) {
          b.x = lerp(b.x, targetX, finalBlend * finalBlend);
          b.y = lerp(b.y, targetY, finalBlend * finalBlend);
          b.r = lerp(b.r, b.toR, finalBlend);
        }

        const minY = railBounds.top + 14;
        const maxY = railBounds.top + railBounds.h - 14;
        b.y = Math.max(minY, Math.min(maxY, b.y));
      }
    }
    prevWallX = targetWallX;
  };

  const renderFlightFrame = (/** @type {number} */ rawU) => {
    const u = clamp01(rawU);
    const sweep = toConstellation ? 1 - (1 - u) ** 2.6 : 1 - (1 - u) ** 1.9;
    const wallX = lerp(startWallX, endWallX, sweep);
    const availW = Math.max(railBounds.w, wallX - railBounds.left);

    if (!toConstellation) {
      stepPushSimulation(wallX, u);
    } else {
      // Returning to All lines: wall sweeps right, each sphere un-presses as soon as availW passes 2*r
      for (const b of flyers) {
        const diam = b.fromR * 2;
        const pinch = clamp01((diam - availW) / Math.max(1, diam - railBounds.w));
        const releaseU = clamp01((u - 0.12) / 0.88);
        const easedRel = 1 - (1 - releaseU) ** 2.4;
        b.x =
          pinch > 0.01
            ? lerp(b.fromX, railBounds.left + b.fromR, 1 - pinch)
            : lerp(railBounds.left + b.fromR, b.toX, easedRel);
        b.y = lerp(b.fromY, b.toY, easedRel);
        b.r = lerp(b.fromR, b.toR, easedRel);
        b.touched = pinch > 0.01 || b.x - b.r < railBounds.left + 2;
      }
    }

    // Build live soft-body nodes strictly from actual wall/neighbor contact (ZERO pre-baked deformation!)
    const liveNodes = flyers.map((b) => {
      const diam = b.r * 2;
      const trapped =
        b.touched && b.x - b.r <= railBounds.left + 8 && b.x + b.r >= wallX - 8 && availW < diam;
      const pinch = trapped ? clamp01((diam - availW) / Math.max(1, diam - railBounds.w)) : 0;
      return {
        cx: b.x,
        cy: b.y,
        rx: pinch <= 0.001 ? b.r : lerp(b.r, b.restRx, pinch),
        ry: pinch <= 0.001 ? b.r : lerp(b.r, b.restRy, pinch),
        pinch,
        touched: b.touched,
      };
    });

    for (let i = 0; i < flyers.length; i += 1) {
      const f = flyers[i];
      const node = liveNodes[i];
      if (f === undefined || node === undefined) continue;

      const pinch = node.pinch;
      const filletR = pinch > 0.92 ? 0 : SOFT_COSMOS_CONFIG.FILLET_MAX * (1 - pinch ** 1.8);
      const gap = pinch > 0.01 ? lerp(2.0, -0.7, pinch ** 1.15) : 2.0;
      const mergeDist = lerp(SOFT_COSMOS_CONFIG.MERGE_DIST, 6.5, pinch);

      // Untouched spheres have infinite bounds -> strictly 100% untouched round spheres until contacted!
      const bBounds = node.touched
        ? {
            left: railBounds.left,
            right: wallX,
            top: railBounds.top,
            bottom: railBounds.top + railBounds.h,
          }
        : { left: -9999, right: 9999, top: -9999, bottom: 9999 };

      const res = computeSoftDrawerBubble(i, liveNodes, bBounds, gap, filletR, mergeDist);

      f.clipPathEl.setAttribute("d", res.pathD);
      const xStr = res.minX.toFixed(1);
      const yStr = res.minY.toFixed(1);
      const wStr = Math.max(1, res.maxX - res.minX).toFixed(1);
      const hStr = Math.max(1, res.maxY - res.minY).toFixed(1);
      for (const rect of f.paintRects) {
        rect.setAttribute("x", xStr);
        rect.setAttribute("y", yStr);
        rect.setAttribute("width", wStr);
        rect.setAttribute("height", hStr);
      }
    }
  };

  renderFlightFrame(0);
  const tick = (/** @type {number} */ now) => {
    if (cleaned) return;
    const u = clamp01((now - t0) / dur);
    renderFlightFrame(u);
    if (u < 1) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
      railEl?.classList.remove("is-flight-landing", "is-rail-sweeping");
      constViewEl?.classList.remove("is-flight-landing");
      cleanup();
    }
  };
  rafId = requestAnimationFrame(tick);

  return cleanup;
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
      const flame = graphHost.querySelector(
        `.t-rescue-flame[data-ephemeral-seat="${escAttr(name)}"]`,
      );
      const nr = s.getBoundingClientRect();
      const oldS = before.seats.get(name);
      if (oldS !== undefined) {
        const dx = (oldS.x - nr.left) / sc;
        const dy = (oldS.y - nr.top) / sc;
        if (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5) {
          const kf = [
            { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)` },
            { transform: "translate(0px, 0px)" },
          ];
          const opts = { duration: 310, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
          s.animate(kf, opts);
          if (flame !== null && typeof flame.animate === "function") flame.animate(kf, opts);
        }
        continue;
      }

      const dx = deckOrigin !== undefined ? (deckOrigin.x - nr.left) / sc : 0;
      const dy = deckOrigin !== undefined ? (deckOrigin.y - nr.top) / sc : -18;
      const delay = Math.min(180, dealIdx * 26);
      dealIdx += 1;
      /** @type {KeyframeAnimationOptions} */
      const dealOpts = {
        duration: 330,
        delay,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "backwards",
      };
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
        dealOpts,
      );
      if (flame !== null && typeof flame.animate === "function") {
        flame.animate(
          [
            { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`, opacity: 0.12 },
            {
              transform: `translate(${(dx * 0.18).toFixed(1)}px, ${(dy * 0.18).toFixed(1)}px)`,
              opacity: 0.96,
              offset: 0.72,
            },
            { transform: "translate(0px, 0px)", opacity: 1 },
          ],
          dealOpts,
        );
      }
    }

    if (poolKey !== null) {
      const foldBtn =
        graphHost.querySelector(`.t-encl-fold-btn[data-fold-pool="${escAttr(poolKey)}"]`) ??
        graphHost.querySelector('.t-encl-fold-btn[data-fold-pool="all-encl"]');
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
      const kf = [
        { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)` },
        { transform: "translate(0px, 0px)" },
      ];
      const opts = { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
      s.animate(kf, opts);
      const flame = graphHost.querySelector(
        `.t-rescue-flame[data-ephemeral-seat="${escAttr(name)}"]`,
      );
      if (flame !== null && typeof flame.animate === "function") flame.animate(kf, opts);
    }
  }

  const targetPoolEl =
    poolKey !== null
      ? graphHost.querySelector(`.t-pool[data-pool-key="${escAttr(poolKey)}"]`)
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
