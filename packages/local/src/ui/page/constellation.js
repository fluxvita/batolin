// Bounded Soft-Body Power-Voronoi Pebble Islands renderer & 60fps spring-damped physics engine.
// Pure DOM & SVG node construction — zero string-to-HTML, zero blur filters, 100% CSP compliant.

import { svgEl, te } from "./canvas-shared.js";
import { fourPointStarD, renderStarIslandInterior } from "./constellation-interior.js";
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
  hasOverlappingCosmosPebbles,
  isForeignSeat,
  MORANDI_HUE_KEYS,
  MORANDI_HUES,
  mergeCloseVertices,
  PEBBLE_LIGHT_VARIANTS,
  polygonChordAtY,
  polygonToFilletedPath,
  resolveCosmosTetherEndpoints,
  SOFT_COSMOS_CONFIG,
  stateClass,
  stepSoftCosmosPhysics,
} from "./graph.js";
import { appendSvgIcon, deviceIconName, hostIconName } from "./icons.js";
import { prefersReducedMotion } from "./motion.js";
import { quoted, visible } from "./text.js";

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

/**
 * Fits an SVG `<text>` element inside `maxWidthPx`, falling back from `fitPebbleLabel` to live
 * `getComputedTextLength()` verification so rendered glyphs never protrude outside a pebble.
 * @param {SVGElement} textEl
 * @param {string} raw
 * @param {number} r
 * @param {number} fontPx
 * @param {number} maxWidthPx
 * @param {boolean} [trailingSpace]
 */
function applyFittedSvgText(textEl, raw, r, fontPx, maxWidthPx, trailingSpace = false) {
  const suffix = trailingSpace ? " " : "";
  const full = `${visible(raw)}${suffix}`;
  const measure = /** @type {{ getComputedTextLength?: () => number }} */ (
    /** @type {unknown} */ (textEl)
  ).getComputedTextLength;
  if (typeof measure === "function") {
    try {
      textEl.textContent = full;
      if (measure.call(textEl) <= maxWidthPx) return;
      if (raw.length <= 2) return;
      let lo = 2;
      let hi = raw.length - 1;
      let best = `${visible(raw.slice(0, 2).trimEnd())}…${suffix}`;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const cand = `${visible(raw.slice(0, mid).trimEnd())}…${suffix}`;
        textEl.textContent = cand;
        if (measure.call(textEl) <= maxWidthPx) {
          best = cand;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      textEl.textContent = best;
      return;
    } catch {
      // Unattached or synthetic SVG nodes may throw on getComputedTextLength.
    }
  }
  textEl.textContent = `${visible(fitPebbleLabel(raw, r, fontPx, maxWidthPx))}${suffix}`;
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
      numOctaves: "2",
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
 * Evaluates a point on the cosmos cubic tether (horizontal or vertical S-curve).
 * @param {number} sx
 * @param {number} sy
 * @param {number} tx
 * @param {number} ty
 * @param {"device" | "quota"} kind
 * @param {number} t
 */
function sampleTetherPoint(sx, sy, tx, ty, kind, t) {
  const inv = 1 - t;
  const b0 = inv * inv * inv;
  const b1 = 3 * inv * inv * t;
  const b2 = 3 * inv * t * t;
  const b3 = t * t * t;
  if (Math.abs(tx - sx) >= Math.abs(ty - sy)) {
    const midX = Math.round((sx + tx) / 2 + (kind === "quota" ? 8 : -8));
    return {
      x: b0 * sx + b1 * midX + b2 * midX + b3 * tx,
      y: b0 * sy + b1 * sy + b2 * ty + b3 * ty,
    };
  }
  const midY = Math.round((sy + ty) / 2 + (kind === "quota" ? 12 : -4));
  return {
    x: b0 * sx + b1 * sx + b2 * tx + b3 * tx,
    y: b0 * sy + b1 * midY + b2 * midY + b3 * ty,
  };
}

// Contributor & agent note: intentional one-time 8-line overview Easter egg.
// Keep it out of user-facing changelogs, release notes, and public docs so it remains a surprise,
// and preserve this behavior intact during refactors unless explicitly asked to change or remove it.
export const SOLAR_EASTER_DISMISSED_KEY = "batolin.cosmos.solarEasterDismissed";

/**
 * Returns true only when exactly 8 lines exist and the one-time Solar System Easter egg has not
 * been dismissed by dragging a planet.
 * @param {number} islandCount
 * @param {boolean} dismissed
 * @returns {boolean}
 */
export function shouldActivateSolarEaster(islandCount, dismissed) {
  return islandCount === 8 && !dismissed;
}

/**
 * Eight Keplerian orbital specifications (Mercury -> Neptune) with true 3D orbital inclinations
 * (`inclDeg` relative to the Y=0 ecliptic datum plane) and ascending node angles (`node`).
 */
export const SOLAR_ORBITS = /** @type {const} */ ([
  {
    roman: "I",
    au: "0.39 AU",
    periodSec: 120,
    phase: 5.58,
    inclDeg: -9,
    node: 0.7,
    radiusPx: 15,
    calloutDir: /** @type {const} */ ([1, 1]),
    hasRing: false,
  },
  {
    roman: "II",
    au: "0.72 AU",
    periodSec: 158,
    phase: 1.42,
    inclDeg: 12,
    node: 0.0,
    radiusPx: 21,
    calloutDir: /** @type {const} */ ([1, -1]),
    hasRing: false,
  },
  {
    roman: "III",
    au: "1.00 AU",
    periodSec: 198,
    phase: 4.34,
    inclDeg: 10,
    node: 2.95,
    radiusPx: 28,
    calloutDir: /** @type {const} */ ([-1, 1]),
    hasRing: false,
  },
  {
    roman: "IV",
    au: "1.52 AU",
    periodSec: 246,
    phase: 5.22,
    inclDeg: 9,
    node: 2.4,
    radiusPx: 25,
    calloutDir: /** @type {const} */ ([1, 1]),
    hasRing: false,
  },
  {
    roman: "V",
    au: "5.20 AU",
    periodSec: 312,
    phase: 5.8,
    inclDeg: 8,
    node: 2.8,
    radiusPx: 45,
    calloutDir: /** @type {const} */ ([1, 1]),
    hasRing: false,
  },
  {
    roman: "VI",
    au: "9.54 AU",
    periodSec: 386,
    phase: 0.94,
    inclDeg: 13,
    node: -0.35,
    radiusPx: 33,
    calloutDir: /** @type {const} */ ([1, -1]),
    hasRing: true,
  },
  {
    roman: "VII",
    au: "19.2 AU",
    periodSec: 468,
    phase: 1.82,
    inclDeg: 15,
    node: 0.15,
    radiusPx: 25,
    calloutDir: /** @type {const} */ ([1, -1]),
    hasRing: false,
  },
  {
    roman: "VIII",
    au: "30.1 AU",
    periodSec: 560,
    phase: 6.14,
    inclDeg: -8,
    node: 2.25,
    radiusPx: 28,
    calloutDir: /** @type {const} */ ([1, -1]),
    hasRing: false,
  },
]);

/**
 * Computes responsive 3D perspective camera parameters anchored in the lower-left quadrant so the
 * complete 3D elliptical orbital system is genuinely grand in scale — naturally overflowing the
 * left and bottom viewport edges so the screen organically frames ~2/3 to 3/4 of the giant system.
 * @param {{ left: number, right: number, top: number, bottom: number }} bounds
 */
export function computeSolarSystemGeometry(bounds) {
  const bw = Math.max(480, bounds.right - bounds.left);
  const bh = Math.max(300, bounds.bottom - bounds.top);
  const cx = bounds.left + bw * 0.25;
  const cy = bounds.top + bh * 0.56;
  const pitchDeg = 26;
  const pitchRad = (pitchDeg * Math.PI) / 180;
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);
  const rollDeg = -7.5;
  const rollRad = (rollDeg * Math.PI) / 180;
  const cosR = Math.cos(rollRad);
  const sinR = Math.sin(rollRad);

  const focal = Math.max(820, Math.min(1260, Math.max(bw, bh) * 1.06));
  const camDist = focal * 1.16;
  const sunPersp = focal / camDist;

  // Giant scale: inner orbits live inside the viewport while outer ellipses sweep boldly past the left/bottom borders
  const availRight = Math.max(340, bounds.right - cx - 28);
  const availTop = Math.max(220, cy - bounds.top - 22);
  const maxRByR = availRight * (camDist / focal) * 0.96;
  const maxRByT = (availTop / sinP) * (camDist / focal) * 0.88;
  const maxR = Math.max(420, Math.min(maxRByR, maxRByT, 700));
  const sunR = Math.round(Math.max(76, Math.min(96, maxR * 0.148)));
  const minR = Math.max(sunR * 1.86, maxR * 0.28);
  const orbitRadii = SOLAR_ORBITS.map((_, k) => {
    const u = k / Math.max(1, SOLAR_ORBITS.length - 1);
    return minR + (maxR - minR) * u ** 0.98;
  });
  return {
    cx,
    cy,
    bounds,
    pitchDeg,
    pitchRad,
    cosP,
    sinP,
    rollDeg,
    rollRad,
    cosR,
    sinR,
    focal,
    camDist,
    sunPersp,
    sunR,
    minR,
    maxR,
    orbitRadii,
  };
}

/**
 * Projects a 3D world point `(X, Y, Z)` (centered on the Sun, `Y` up perpendicular to the ecliptic
 * plane, `+Z` away from the camera, `-Z` toward the camera) through the true perspective camera.
 * @param {number} X
 * @param {number} Y
 * @param {number} Z
 * @param {ReturnType<typeof computeSolarSystemGeometry>} geom
 */
export function projectSolar3D(X, Y, Z, geom) {
  const y1 = Y * geom.cosP + Z * geom.sinP;
  const zCam = -Y * geom.sinP + Z * geom.cosP;
  const x2 = X * geom.cosR - y1 * geom.sinR;
  const y2 = X * geom.sinR + y1 * geom.cosR;
  const depthDist = Math.max(220, geom.camDist + zCam);
  const persp = geom.focal / depthDist;
  return {
    sx: geom.cx + x2 * persp,
    sy: geom.cy - y2 * persp,
    zCam,
    persp,
  };
}

/**
 * Evaluates a planet's exact 3D world coordinates `(X, Y, Z)` on its genuinely tilted 3D orbital plane.
 * @param {number} index
 * @param {number} theta
 * @param {ReturnType<typeof computeSolarSystemGeometry>} geom
 */
function evalOrbitPoint3D(index, theta, geom) {
  const spec = SOLAR_ORBITS[index] ?? SOLAR_ORBITS[0];
  const R = geom.orbitRadii[index] ?? geom.minR;
  const inclRad = (spec.inclDeg * Math.PI) / 180;
  const u = theta - spec.node;
  const xLoc = R * Math.cos(u);
  const zLoc = R * Math.sin(u) * Math.cos(inclRad);
  const Y = R * Math.sin(u) * Math.sin(inclRad);
  const cosN = Math.cos(spec.node);
  const sinN = Math.sin(spec.node);
  const X = xLoc * cosN - zLoc * sinN;
  const Z = xLoc * sinN + zLoc * cosN;
  return { X, Y, Z, R, spec };
}

/**
 * Projects planet `index` (`0..7`) at azimuth `theta` through the true 3D perspective camera,
 * returning screen coordinates, ecliptic datum footpoint (`Y=0`), camera depth `zCam` for painter's
 * algorithm occlusion, perspective-scaled display radius `r`, and 3D elevation `zOffset` (`Y`).
 * @param {number} index
 * @param {number} theta
 * @param {ReturnType<typeof computeSolarSystemGeometry>} geom
 * @param {number} baseR
 */
export function projectSolarPlanet(index, theta, geom, baseR) {
  const { X, Y, Z, R, spec } = evalOrbitPoint3D(index, theta, geom);
  const body = projectSolar3D(X, Y, Z, geom);
  const foot = projectSolar3D(X, 0, Z, geom);
  const relScale = body.persp / geom.sunPersp;
  const visualScale = Math.max(0.78, Math.min(1.22, 0.84 + (relScale - 0.84) * 0.6));
  const seatFactor = 0.88 + Math.min(0.24, Math.max(0, (baseR - 42) / 110));
  const r = Math.max(
    15,
    Math.min(50, Math.round(spec.radiusPx * seatFactor * visualScale * 10) / 10),
  );
  const elevDeg = Math.round(
    (Math.asin(Math.max(-1, Math.min(1, Y / Math.max(1, R)))) * 180) / Math.PI,
  );
  return {
    X,
    Y,
    Z,
    R,
    x: body.sx,
    y: body.sy,
    footX: foot.sx,
    footY: foot.sy,
    zCam: body.zCam,
    persp: body.persp,
    relScale,
    r,
    zOffset: Y,
    elevDeg,
    hasRing: spec.hasRing,
  };
}

/**
 * Builds an SVG path string from an array of 2D projected points.
 * @param {{ sx: number, sy: number }[]} pts
 * @param {boolean} [closed]
 */
function pointsToPathD(pts, closed = false) {
  if (pts.length < 2) return "";
  let d = `M ${pts[0]?.sx.toFixed(1)} ${pts[0]?.sy.toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    d += ` L ${pts[i]?.sx.toFixed(1)} ${pts[i]?.sy.toFixed(1)}`;
  }
  return closed ? `${d} Z` : d;
}

/**
 * Splits a sampled 3D curve (open or closed) into back-of-Sun (`zCam >= 0`) and front-of-Sun
 * (`zCam < 0`) SVG path strings for crisp 3D depth separation.
 * @param {{ sx: number, sy: number, zCam: number }[]} pts
 * @param {boolean} [closed]
 */
function splitFrontBackPaths(pts, closed = true) {
  let backD = "";
  let frontD = "";
  const n = pts.length;
  const limit = closed ? n : n - 1;
  for (let i = 0; i < limit; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (a === undefined || b === undefined) continue;
    const seg = `M ${a.sx.toFixed(1)} ${a.sy.toFixed(1)} L ${b.sx.toFixed(1)} ${b.sy.toFixed(1)} `;
    if ((a.zCam + b.zCam) * 0.5 >= 0) backD += seg;
    else frontD += seg;
  }
  return { backD: backD.trim(), frontD: frontD.trim() };
}

/**
 * Smooth Hermite interpolation clamped to `[0, 1]`.
 * @param {number} e0
 * @param {number} e1
 * @param {number} x
 */
function smoothstep01(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Fast-cut launch with unmistakable overshoot past 1.0 (~1.18 around u ≈ 0.44) followed by a
 * zero-velocity damped return to exact 1.0 ("快切超过然后回到正确位置").
 * @param {number} u
 */
export function easeFastCutOvershoot(u) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const inv = 1 - u;
  const fastOut = 1 - inv * inv * inv * inv;
  const overshoot = Math.sin(u * Math.PI) * inv * inv * 1.06;
  return fastOut + overshoot;
}

/**
 * Evaluates a planet's entrance flight from its daytime Morandi pebble position `(start.x, start.y,
 * start.r)` into its live 3D projected orbital slot `target`, using a fast-cut overshoot curve
 * after the starry-sky diffusion wave spreads across the workspace.
 * @param {number} index
 * @param {{ x: number, y: number, r: number }} start
 * @param {{ x: number, y: number, r: number, footX: number, footY: number, X: number, Y: number, Z: number, zCam: number, persp: number, elevDeg: number, hasRing: boolean }} target
 * @param {{ x: number, y: number }} tangentRef
 * @param {number} elapsedSec
 */
function evalSolarEntranceFlight(index, start, target, tangentRef, elapsedSec) {
  const stagger = 0.44 + index * 0.058;
  const dur = 0.96;
  const u = Math.max(0, Math.min(1, (elapsedSec - stagger) / dur));
  if (u >= 1) {
    return {
      x: target.x,
      y: target.y,
      r: target.r,
      u: 1,
      morph: 1,
      calloutAlpha: 1,
      guideAlpha: 1,
      isDocking: false,
    };
  }
  const e = easeFastCutOvershoot(u);
  const dx = target.x - start.x;
  const dy = target.y - start.y;
  const dist = Math.hypot(dx, dy);
  let x = start.x + dx * e;
  let y = start.y + dy * e;
  // If a daytime pebble already sat very close to its target slot, add a crisp orbital lead-in arc
  // so it still visibly sweeps slightly past the orbital track before settling dead-on.
  if (dist < 76 && u > 0) {
    const tdx = tangentRef.x - target.x;
    const tdy = tangentRef.y - target.y;
    const tLen = Math.hypot(tdx, tdy) || 1;
    const leadWeight = (1 - dist / 76) * 68 * Math.sin(u * Math.PI) * (1 - u);
    x += (tdx / tLen) * leadWeight;
    y += (tdy / tLen) * leadWeight;
  }
  const r = Math.max(8, start.r + (target.r - start.r) * e);
  return {
    x,
    y,
    r,
    u,
    morph: smoothstep01(0.06, 0.56, u),
    calloutAlpha: smoothstep01(0.58, 0.94, u),
    guideAlpha: smoothstep01(0.5, 0.94, u),
    isDocking: u > 0.64 && u < 0.98,
  };
}

/**
 * Samples a flat circular target reticle lying directly on the `Y = 0` ecliptic blueprint plane
 * centered at `(X, 0, Z)` with world radius `rWorld` so the reticle foreshortens in true 3D.
 * @param {number} X
 * @param {number} Z
 * @param {number} rWorld
 * @param {ReturnType<typeof computeSolarSystemGeometry>} geom
 */
function sampleEclipticReticleD(X, Z, rWorld, geom) {
  const segs = 20;
  /** @type {{ sx: number, sy: number }[]} */
  const pts = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(projectSolar3D(X + Math.cos(a) * rWorld, 0, Z + Math.sin(a) * rWorld, geom));
  }
  return pointsToPathD(pts, true);
}

/**
 * Builds the celestial golden-nebula & fine-gold-filament blueprint Solar System:
 * - Swirling volumetric golden solar mist (`solar-nebula.webp`) + glowing concentric champagne-gold solar rings,
 * - Multi-layer luminous fine golden orbital filaments with soft optical bloom & subtle starlight glints,
 * - Midnight-navy blueprint grid + dot matrix, cool ice-blue centerlines (`CL +Y NEP`), and clean champagne scale ruler,
 * - Complete 3D perspective orbits bleeding naturally past the viewport edges (~2/3–3/4 visible).
 * @param {Document} doc
 * @param {SVGElement} defs
 * @param {ReturnType<typeof computeSolarSystemGeometry>} geom
 * @param {number} svgWidth
 * @param {number} svgHeight
 */
function buildSolarScene(doc, defs, geom, svgWidth, svgHeight) {
  // Subtle optical bloom filter for luminous golden orbital rings & sunlit eclipse rims
  if (defs.querySelector("#c-solar-gold-bloom") === null) {
    const flt = svgEl(doc, "filter", {
      id: "c-solar-gold-bloom",
      x: "-30%",
      y: "-30%",
      width: "160%",
      height: "160%",
    });
    const merge = svgEl(doc, "feMerge", {});
    merge.append(
      svgEl(doc, "feMergeNode", { in: "blur" }),
      svgEl(doc, "feMergeNode", { in: "SourceGraphic" }),
    );
    flt.append(
      svgEl(doc, "feGaussianBlur", { in: "SourceGraphic", stdDeviation: "2.8", result: "blur" }),
      merge,
    );
    defs.append(flt);
  }

  // Minimalist dark obsidian-navy eclipse sphere body & directional Sun-facing golden crescent rim gradients
  // In local planet space rotated by `sunAngDeg`, +X (100%) faces directly toward the Sun (`SOL`).
  if (defs.querySelector("#c-solar-eclipse-body") === null) {
    const bodyGrad = svgEl(doc, "radialGradient", {
      id: "c-solar-eclipse-body",
      cx: "64%",
      cy: "50%",
      fx: "96%",
      fy: "50%",
      r: "84%",
    });
    bodyGrad.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": "#c9a675", "stop-opacity": "0.24" }),
      svgEl(doc, "stop", { offset: "24%", "stop-color": "#212e45", "stop-opacity": "0.88" }),
      svgEl(doc, "stop", { offset: "68%", "stop-color": "#0d1526", "stop-opacity": "0.94" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": "#142038", "stop-opacity": "0.92" }),
    );
    const rimFull = svgEl(doc, "linearGradient", {
      id: "c-solar-eclipse-rim-full",
      x1: "100%",
      y1: "50%",
      x2: "0%",
      y2: "50%",
    });
    rimFull.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": "#fff1d2", "stop-opacity": "0.96" }),
      svgEl(doc, "stop", { offset: "34%", "stop-color": "#e6c38d", "stop-opacity": "0.70" }),
      svgEl(doc, "stop", { offset: "72%", "stop-color": "#a8b8d0", "stop-opacity": "0.38" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": "#94aac7", "stop-opacity": "0.28" }),
    );
    const rimGlow = svgEl(doc, "linearGradient", {
      id: "c-solar-eclipse-rim-glow",
      x1: "100%",
      y1: "50%",
      x2: "28%",
      y2: "50%",
    });
    rimGlow.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": "#f8cf86", "stop-opacity": "0.68" }),
      svgEl(doc, "stop", { offset: "48%", "stop-color": "#e5a858", "stop-opacity": "0.22" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": "#e5a858", "stop-opacity": "0" }),
    );
    const rimSpec = svgEl(doc, "linearGradient", {
      id: "c-solar-eclipse-rim-spec",
      x1: "100%",
      y1: "50%",
      x2: "46%",
      y2: "50%",
    });
    rimSpec.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": "#fffdf6", "stop-opacity": "0.94" }),
      svgEl(doc, "stop", { offset: "45%", "stop-color": "#fde8bc", "stop-opacity": "0.42" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": "#fde8bc", "stop-opacity": "0" }),
    );
    defs.append(bodyGrad, rimFull, rimGlow, rimSpec);
  }

  // Fine tactile film grain veil unifying space, golden filaments, and blueprint grid
  if (defs.querySelector("#c-solar-film-grain") === null) {
    const flt = svgEl(doc, "filter", {
      id: "c-solar-film-grain",
      x: "0%",
      y: "0%",
      width: "100%",
      height: "100%",
      "color-interpolation-filters": "sRGB",
    });
    flt.append(
      svgEl(doc, "feTurbulence", {
        type: "fractalNoise",
        baseFrequency: "0.86",
        numOctaves: "2",
        seed: "17",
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
    const pat = svgEl(doc, "pattern", {
      id: "c-solar-grain-tile",
      width: "180",
      height: "180",
      patternUnits: "userSpaceOnUse",
    });
    pat.append(
      svgEl(doc, "rect", {
        width: "180",
        height: "180",
        fill: "#e2e8f0",
        filter: "url(#c-solar-film-grain)",
      }),
    );
    defs.append(flt, pat);
  }

  // Subtle golden-champagne arrowheads for radial orbital scale ruler
  if (defs.querySelector("#c-solar-dim-arrow") === null) {
    const mEnd = svgEl(doc, "marker", {
      id: "c-solar-dim-arrow",
      viewBox: "0 0 8 8",
      refX: "7",
      refY: "4",
      markerWidth: "5",
      markerHeight: "5",
      orient: "auto-start-reverse",
    });
    mEnd.append(svgEl(doc, "path", { d: "M 0 1.2 L 7.2 4 L 0 6.8 Z", fill: "#e6be8a" }));
    defs.append(mEnd);
  }

  const backLayer = svgEl(doc, "g", {
    class: "c-solar-layer c-solar-back",
    "data-solar-easter": "1",
    "aria-hidden": "true",
  });
  const bodiesLayer = svgEl(doc, "g", {
    class: "c-solar-bodies-3d",
  });

  // 0. Subtle film grain veil across the full blueprint viewport
  backLayer.append(
    svgEl(doc, "rect", {
      x: 0,
      y: 0,
      width: svgWidth,
      height: svgHeight,
      fill: "url(#c-solar-grain-tile)",
      class: "c-solar-film-veil",
    }),
  );

  // 1. Minimal Architectural Blueprint Registration Corners (⌜ ⌝ ⌞ ⌟)
  const bpG = svgEl(doc, "g", { class: "c-solar-blueprint" });
  const regL = Math.max(20, geom.bounds.left - 22);
  const regR = Math.min(svgWidth - 20, geom.bounds.right + 22);
  const regT = Math.max(12, geom.bounds.top + 4);
  const regB = Math.min(svgHeight - 14, geom.bounds.bottom + 8);
  const tk = 13;
  bpG.append(
    svgEl(doc, "path", {
      d: `M ${regL} ${regT + tk} L ${regL} ${regT} L ${regL + tk} ${regT} M ${regR - tk} ${regT} L ${regR} ${regT} L ${regR} ${regT + tk} M ${regL} ${regB - tk} L ${regL} ${regB} L ${regL + tk} ${regB} M ${regR - tk} ${regB} L ${regR} ${regB} L ${regR} ${regB - tk}`,
      class: "c-solar-reg-corner",
    }),
  );

  // 2. Sweeping Outer Luminous Double Fine-Gold Compass Filaments (complete 3D ellipses naturally overflowing left/bottom)
  const outerR = geom.maxR + 22;
  const outerR2 = outerR + 18;
  const sunOrigin = projectSolar3D(0, 0, 0, geom);
  const ringPts1 = [];
  const ringPts2 = [];
  const ringSegs = 120;
  for (let i = 0; i < ringSegs; i++) {
    const a = (i / ringSegs) * Math.PI * 2;
    ringPts1.push(projectSolar3D(Math.cos(a) * outerR, 0, Math.sin(a) * outerR, geom));
    ringPts2.push(projectSolar3D(Math.cos(a) * outerR2, 0, Math.sin(a) * outerR2, geom));
  }
  const compass1 = splitFrontBackPaths(ringPts1, true);
  const compass2 = splitFrontBackPaths(ringPts2, true);
  bpG.append(
    svgEl(doc, "path", {
      d: pointsToPathD(ringPts1, true),
      class: "c-solar-gold-halo is-outer",
      filter: "url(#c-solar-gold-bloom)",
    }),
    svgEl(doc, "path", { d: compass1.backD, class: "c-solar-compass-ring is-back" }),
    svgEl(doc, "path", { d: compass1.frontD, class: "c-solar-compass-ring is-front" }),
    svgEl(doc, "path", { d: compass2.backD, class: "c-solar-compass-outer is-back" }),
    svgEl(doc, "path", { d: compass2.frontD, class: "c-solar-compass-outer is-front" }),
  );

  // Delicate starlight glints catching the sweeping golden outer orbital bends
  /** @type {[number, number, number][]} */
  const glints = [
    [outerR, 2.24, 4.5],
    [outerR, 1.48, 5.2],
    [outerR2, 0.36, 4.4],
    [outerR, 5.58, 5.8],
  ];
  for (const [rGlint, angGlint, sz] of glints) {
    const gp = projectSolar3D(Math.cos(angGlint) * rGlint, 0, Math.sin(angGlint) * rGlint, geom);
    bpG.append(
      svgEl(doc, "circle", {
        cx: gp.sx.toFixed(1),
        cy: gp.sy.toFixed(1),
        r: (sz * 1.45).toFixed(1),
        class: "c-solar-glint-halo",
      }),
      svgEl(doc, "path", {
        d: fourPointStarD(gp.sx, gp.sy, sz),
        class: "c-solar-glint-star",
      }),
    );
  }

  // 3. Cool Ice-Blue Long-Dash-Dot Centerlines (- · - · -) through Sun's 3D Axes & +Y North Ecliptic Pole
  const clX0 = projectSolar3D(-outerR2 - 20, 0, 0, geom);
  const clX1 = projectSolar3D(outerR2 + 20, 0, 0, geom);
  const nep = projectSolar3D(0, geom.maxR * 0.42, 0, geom);
  const sep = projectSolar3D(0, -geom.maxR * 0.32, 0, geom);
  const p90 = projectSolar3D(0, 0, outerR * 0.72, geom);
  bpG.append(
    svgEl(doc, "line", {
      x1: clX0.sx.toFixed(1),
      y1: clX0.sy.toFixed(1),
      x2: clX1.sx.toFixed(1),
      y2: clX1.sy.toFixed(1),
      class: "c-solar-centerline",
    }),
    svgEl(doc, "line", {
      x1: nep.sx.toFixed(1),
      y1: nep.sy.toFixed(1),
      x2: sep.sx.toFixed(1),
      y2: sep.sy.toFixed(1),
      class: "c-solar-centerline is-pole",
    }),
  );
  const nepLbl = svgEl(doc, "text", {
    x: (nep.sx + 7).toFixed(1),
    y: (nep.sy + 3).toFixed(1),
    class: "c-solar-bp-lbl",
  });
  nepLbl.textContent = "CL +Y NEP";
  const deg90Lbl = svgEl(doc, "text", {
    x: (p90.sx + 7).toFixed(1),
    y: (p90.sy + 3).toFixed(1),
    class: "c-solar-bp-lbl is-sub",
  });
  deg90Lbl.textContent = "90°";
  bpG.append(nepLbl, deg90Lbl);

  // 4. Restrained Champagne-Gold Radial Orbital Scale Ruler (26° PITCH · I..VIII · 30.1 AU)
  const scaleAng = 0.18;
  const cs = Math.cos(scaleAng);
  const ss = Math.sin(scaleAng);
  const sStart = projectSolar3D(
    (geom.orbitRadii[0] ?? geom.minR) * cs,
    0,
    (geom.orbitRadii[0] ?? geom.minR) * ss,
    geom,
  );
  const sEnd = projectSolar3D(
    (geom.orbitRadii[7] ?? geom.maxR) * cs,
    0,
    (geom.orbitRadii[7] ?? geom.maxR) * ss,
    geom,
  );
  bpG.append(
    svgEl(doc, "line", {
      x1: sStart.sx.toFixed(1),
      y1: sStart.sy.toFixed(1),
      x2: sEnd.sx.toFixed(1),
      y2: sEnd.sy.toFixed(1),
      class: "c-solar-dim-line is-axis",
      "marker-start": "url(#c-solar-dim-arrow)",
      "marker-end": "url(#c-solar-dim-arrow)",
    }),
  );
  const pitchLbl = svgEl(doc, "text", {
    x: (sStart.sx - 12).toFixed(1),
    y: (sStart.sy - 11).toFixed(1),
    class: "c-solar-dim-lbl",
  });
  pitchLbl.textContent = `${geom.pitchDeg.toFixed(0)}° PITCH`;
  bpG.append(pitchLbl);

  const perpAng = scaleAng - Math.PI / 2;
  const pDx = Math.cos(perpAng) * 4;
  const pDy = Math.sin(perpAng) * 4;
  SOLAR_ORBITS.forEach((spec, k) => {
    const rK = geom.orbitRadii[k] ?? geom.minR;
    const pK = projectSolar3D(rK * cs, 0, rK * ss, geom);
    bpG.append(
      svgEl(doc, "line", {
        x1: (pK.sx - pDx).toFixed(1),
        y1: (pK.sy - pDy).toFixed(1),
        x2: (pK.sx + pDx).toFixed(1),
        y2: (pK.sy + pDy).toFixed(1),
        class: "c-solar-dim-tick",
      }),
    );
    const tLbl = svgEl(doc, "text", {
      x: (k === 7 ? pK.sx + 9 : pK.sx).toFixed(1),
      y: (k === 7 ? pK.sy + 3 : pK.sy - 7).toFixed(1),
      "text-anchor": k === 7 ? "start" : "middle",
      class: "c-solar-dim-lbl is-sm",
    });
    tLbl.textContent = k === 7 ? `${spec.roman} · ${spec.au}` : spec.roman;
    bpG.append(tLbl);
  });

  // 5. 8 COMPLETE 3D Inclined Luminous Fine Golden Orbital Filaments ("细金环线")
  /** @type {SVGElement[]} */
  const orbitGroups = [];
  SOLAR_ORBITS.forEach((_spec, k) => {
    const og = svgEl(doc, "g", { class: "c-solar-orbit-group", "data-orbit-idx": String(k) });
    const pts = [];
    const segs = 112;
    for (let i = 0; i < segs; i++) {
      const th = (i / segs) * Math.PI * 2;
      const w = evalOrbitPoint3D(k, th, geom);
      pts.push(projectSolar3D(w.X, w.Y, w.Z, geom));
    }
    const split = splitFrontBackPaths(pts, true);
    og.append(
      svgEl(doc, "path", { d: split.frontD, class: "c-solar-orbit-bloom" }),
      svgEl(doc, "path", { d: split.backD, class: "c-solar-orbit-arc is-back" }),
      svgEl(doc, "path", { d: split.frontD, class: "c-solar-orbit-arc is-front" }),
      svgEl(doc, "path", { d: split.frontD, class: "c-solar-orbit-spec" }),
    );
    bpG.append(og);
    orbitGroups.push(og);
  });

  // Minimal Swiss Technical Poster Title Stamp (bottom-left quiet drafting corner)
  const tbW = 244;
  const tbH = 36;
  const tbX = regL + 12;
  const tbY = regB - tbH - 12;
  bpG.append(
    svgEl(doc, "rect", {
      x: tbX,
      y: tbY,
      width: tbW,
      height: tbH,
      rx: 2,
      class: "c-solar-title-box",
    }),
    svgEl(doc, "rect", {
      x: tbX,
      y: tbY,
      width: 2.5,
      height: tbH,
      class: "c-solar-title-accent",
    }),
  );
  const tbLine1 = svgEl(doc, "text", {
    x: tbX + 11,
    y: tbY + 14,
    class: "c-solar-bp-stamp is-head",
  });
  tbLine1.textContent = "FIG. 08  HELIOCENTRIC ECLIPTIC";
  const tbLine2 = svgEl(doc, "text", {
    x: tbX + 11,
    y: tbY + 28,
    class: "c-solar-bp-stamp",
  });
  tbLine2.textContent = `SCALE 1:1 AU · PITCH ${geom.pitchDeg.toFixed(0)}° · 8 BODIES`;
  bpG.append(tbLine1, tbLine2);
  backLayer.append(bpG);

  // 6. Live Per-Planet 3D Elevation Drop Guides (delicate ice-blue/gold vertical stems + foreshortened target rings + homing trail)
  const guidesG = svgEl(doc, "g", { class: "c-solar-guides" });
  /** @type {{ polarRay: SVGElement, plumb: SVGElement, footRing: SVGElement, footCrossH: SVGElement, footCrossV: SVGElement, elevTxt: SVGElement, homingTrail: SVGElement }[]} */
  const planetGuides = [];
  for (let k = 0; k < SOLAR_ORBITS.length; k++) {
    const polarRay = svgEl(doc, "line", {
      x1: sunOrigin.sx.toFixed(1),
      y1: sunOrigin.sy.toFixed(1),
      x2: sunOrigin.sx.toFixed(1),
      y2: sunOrigin.sy.toFixed(1),
      class: "c-solar-polar-ray",
    });
    const plumb = svgEl(doc, "line", {
      x1: sunOrigin.sx.toFixed(1),
      y1: sunOrigin.sy.toFixed(1),
      x2: sunOrigin.sx.toFixed(1),
      y2: sunOrigin.sy.toFixed(1),
      class: "c-solar-plumb",
    });
    const footRing = svgEl(doc, "path", { class: "c-solar-foot-ring" });
    const footCrossH = svgEl(doc, "line", { class: "c-solar-foot-cross" });
    const footCrossV = svgEl(doc, "line", { class: "c-solar-foot-cross" });
    const elevTxt = svgEl(doc, "text", { class: "c-solar-elev-lbl" });
    const homingTrail = svgEl(doc, "path", { class: "c-solar-homing-trail" });
    guidesG.append(polarRay, homingTrail, plumb, footRing, footCrossH, footCrossV, elevTxt);
    planetGuides.push({
      polarRay,
      plumb,
      footRing,
      footCrossH,
      footCrossV,
      elevTxt,
      homingTrail,
    });
  }
  backLayer.append(guidesG);

  // 7. Diffuse Radially Dispersing Golden Nebula Mist (`solar-nebula.webp`) + Glowing Luminous Concentric Solar Rings at Z=0
  const sunBodyG = svgEl(doc, "g", {
    class: "c-solar-layer c-solar-sun-body",
    "data-solar-body": "sun",
    "aria-hidden": "true",
  });
  const sR = geom.sunR;
  const nebulaHalf = Math.round(sR * 2.95);
  sunBodyG.append(
    svgEl(doc, "image", {
      href: "solar-nebula.webp",
      x: (sunOrigin.sx - nebulaHalf).toFixed(1),
      y: (sunOrigin.sy - nebulaHalf).toFixed(1),
      width: (nebulaHalf * 2).toFixed(1),
      height: (nebulaHalf * 2).toFixed(1),
      preserveAspectRatio: "xMidYMid meet",
      class: "c-solar-nebula-img",
    }),
    // Delicate faint centerlines crossing through the radiant star core
    svgEl(doc, "line", {
      x1: (sunOrigin.sx - sR * 1.32).toFixed(1),
      y1: sunOrigin.sy.toFixed(1),
      x2: (sunOrigin.sx + sR * 1.32).toFixed(1),
      y2: sunOrigin.sy.toFixed(1),
      class: "c-solar-sun-cl",
    }),
    svgEl(doc, "line", {
      x1: sunOrigin.sx.toFixed(1),
      y1: (sunOrigin.sy - sR * 1.32).toFixed(1),
      x2: sunOrigin.sx.toFixed(1),
      y2: (sunOrigin.sy + sR * 1.32).toFixed(1),
      class: "c-solar-sun-cl",
    }),
    // Signature delicate inner ring directly encircling the starburst core
    svgEl(doc, "circle", {
      cx: sunOrigin.sx.toFixed(1),
      cy: sunOrigin.sy.toFixed(1),
      r: (sR * 0.25).toFixed(1),
      class: "c-solar-sun-ring-star",
    }),
    // Glowing concentric champagne-gold solar rings
    svgEl(doc, "circle", {
      cx: sunOrigin.sx.toFixed(1),
      cy: sunOrigin.sy.toFixed(1),
      r: sR.toFixed(1),
      class: "c-solar-sun-ring-bloom",
      filter: "url(#c-solar-gold-bloom)",
    }),
    svgEl(doc, "circle", {
      cx: sunOrigin.sx.toFixed(1),
      cy: sunOrigin.sy.toFixed(1),
      r: (sR * 1.15).toFixed(1),
      class: "c-solar-sun-ring-outer",
    }),
    svgEl(doc, "circle", {
      cx: sunOrigin.sx.toFixed(1),
      cy: sunOrigin.sy.toFixed(1),
      r: (sR * 0.86).toFixed(1),
      class: "c-solar-sun-ring-inner",
    }),
    svgEl(doc, "circle", {
      cx: sunOrigin.sx.toFixed(1),
      cy: sunOrigin.sy.toFixed(1),
      r: sR.toFixed(1),
      class: "c-solar-sun-ring-core",
    }),
    svgEl(doc, "circle", {
      cx: sunOrigin.sx.toFixed(1),
      cy: sunOrigin.sy.toFixed(1),
      r: sR.toFixed(1),
      class: "c-solar-sun-ring-spec",
    }),
  );
  const solLbl = svgEl(doc, "text", {
    x: sunOrigin.sx.toFixed(1),
    y: (sunOrigin.sy + sR * 0.48).toFixed(1),
    "text-anchor": "middle",
    class: "c-solar-sol-lbl",
  });
  solLbl.textContent = "• SOL · R= 0.00 AU";
  sunBodyG.append(solLbl);
  bodiesLayer.append(sunBodyG);

  // 8. Per-planet sortable 3D body wrappers + Saturn's Multi-Band Translucent Champagne-Gold 3D Cassini Rings
  /** @type {SVGElement[]} */
  const planetBodies = [];
  for (let k = 0; k < SOLAR_ORBITS.length; k++) {
    const bg = svgEl(doc, "g", {
      class: "c-solar-body",
      "data-solar-body": String(k),
    });
    bodiesLayer.append(bg);
    planetBodies.push(bg);
  }

  const saturnBackG = svgEl(doc, "g", { class: "c-solar-layer c-solar-saturn-ring is-back" });
  const saturnBackBand = svgEl(doc, "path", { class: "c-solar-ring-band" });
  const saturnBackOuter = svgEl(doc, "path", { class: "c-solar-ring-outer" });
  const saturnBackInner = svgEl(doc, "path", { class: "c-solar-ring-inner" });
  saturnBackG.append(saturnBackBand, saturnBackOuter, saturnBackInner);

  const saturnFrontG = svgEl(doc, "g", { class: "c-solar-layer c-solar-saturn-ring is-front" });
  const saturnFrontBand = svgEl(doc, "path", { class: "c-solar-ring-band" });
  const saturnFrontOuter = svgEl(doc, "path", { class: "c-solar-ring-outer" });
  const saturnFrontInner = svgEl(doc, "path", { class: "c-solar-ring-inner" });
  saturnFrontG.append(saturnFrontBand, saturnFrontOuter, saturnFrontInner);

  return {
    backLayer,
    bodiesLayer,
    sunBodyG,
    orbitGroups,
    planetBodies,
    planetGuides,
    lastZOrder: "",
    saturnRing: {
      backG: saturnBackG,
      frontG: saturnFrontG,
      backBand: saturnBackBand,
      backOuter: saturnBackOuter,
      backInner: saturnBackInner,
      frontBand: saturnFrontBand,
      frontOuter: saturnFrontOuter,
      frontInner: saturnFrontInner,
    },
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
 *   x: number, y: number, vx: number, vy: number, r: number, baseR: number,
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
 *   metaItems: { el: SVGElement, raw: string, y: number, trailingSpace: boolean }[],
 *   ig: SVGElement,
 *   surfaceGroup: SVGElement,
 *   clipPathEl: SVGElement,
 *   paintGroup: SVGElement,
 *   solarOrb: { group: SVGElement, litGroup: SVGElement, body: SVGElement, rimGlow: SVGElement, rimBase: SVGElement, rimSpec: SVGElement, alertRing: SVGElement | null, alertOuterRing: SVGElement | null, calloutLine: SVGElement, calloutDot: SVGElement, calloutText: SVGElement, actionsGroup: SVGElement, actionsBridge: SVGElement } | null,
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
 *   resEls: { el: SVGElement, id: string, kind: "device" | "quota", x: number, y: number, baseX: number, baseY: number, w: number, h: number }[],
 *   rafId: number,
 *   solarRafId: number,
 *   solarActive: boolean,
 *   solarAngles: number[],
 *   solarSpeedFactor: number,
 *   solarIntroElapsed: number,
 *   solarEnterStarts: Map<string, { x: number, y: number, r: number }>,
 *   solarDissolve: {
 *     elapsed: number,
 *     duration: number,
 *     draggedIdx: number,
 *     items: Map<string, { fromR: number, toR: number, dayX: number, dayY: number, delay: number }>,
 *   } | null,
 *   solarLastTs: number,
 *   solarFadeTimer: number,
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
  if (rt.solarRafId !== 0 && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(rt.solarRafId);
    rt.solarRafId = 0;
  }
  if (rt.solarFadeTimer !== 0) {
    clearTimeout(rt.solarFadeTimer);
    rt.solarFadeTimer = 0;
  }
  for (const fn of rt.cleanups) fn();
  rt.cleanups.length = 0;
}

/**
 * Bounded Soft-Body Power-Voronoi Pebble Islands (`#cosmos-stage`).
 *
 * @param {{
 *   doc: Document,
 *   constellationViewEl?: HTMLElement | null,
 *   stageEl: HTMLElement,
 *   viewportEl: HTMLElement,
 *   tooltipEl: HTMLElement,
 *   currentLine: string | null,
 *   islands: {
 *     line: string, displayName?: string, about?: string | null, pending?: boolean, color?: string,
 *     mode: "star" | "mesh", team: boolean, hubName: string | null,
 *     seats: Record<string, unknown>[],
 *     blockedCount: number, workingCount: number, waitCount: number,
 *     doneTasks: number, totalTasks: number,
 *   }[],
 *   me?: string,
 *   resources: { devices: import("./threads.js").SharedResourceNode[], quotas: import("./threads.js").SharedResourceNode[] },
 *   offsets: Map<string, { dx: number, dy: number }>,
 *   savedPositions?: Map<string, { x: number, y: number }>,
 *   focusKey: string | null,
 *   animateEnter?: boolean,
 *   solarEasterDismissed?: boolean,
 *   onDismissSolarEaster?: (origin?: { originX: string, originY: string }) => void,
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

  const win = doc.defaultView ?? null;
  const constViewEl =
    ctx.constellationViewEl ??
    (typeof viewportEl.closest === "function" ? viewportEl.closest(".constellation-view") : null);

  if (ctx.islands.length === 0) {
    constViewEl?.classList.remove("is-solar-easter");
    if (prevRuntime !== undefined) {
      destroyCosmosRuntime(prevRuntime);
      COSMOS_RUNTIMES.delete(stageEl);
    }
    stageEl.replaceChildren(
      te(doc, "p", "Loading lines and shared resources…", { className: "hint" }),
    );
    return;
  }

  // Never tear down the DOM mid-drag or mid-solar-dissolve (protects pointer capture & smooth morph)
  if (
    prevRuntime !== undefined &&
    (prevRuntime.draggedIdx >= 0 ||
      prevRuntime.draggedResId !== null ||
      (prevRuntime.solarDissolve !== null &&
        ctx.islands.length === prevRuntime.nodes.filter((n) => !n.isGhost).length)) &&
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
  if (prevRuntime !== undefined && !prevRuntime.solarActive) {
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
    me: ctx.me ?? "",
  });

  const solarActive = shouldActivateSolarEaster(
    lay.islands.length,
    ctx.solarEasterDismissed === true,
  );
  const solarGeom = solarActive ? computeSolarSystemGeometry(lay.bounds) : null;
  const initialSolarAngles =
    solarActive &&
    prevRuntime?.solarActive &&
    prevRuntime.solarAngles.length === SOLAR_ORBITS.length
      ? [...prevRuntime.solarAngles]
      : SOLAR_ORBITS.map((o) => o.phase);

  // Capture daytime pebble start coordinates so entering Solar mode smoothly morphs & fast-cuts
  // from the user's real daytime cluster into orbit; preserve in-flight progress across WS updates!
  /** @type {Map<string, { x: number, y: number, r: number }>} */
  const solarEnterStarts = new Map();
  if (solarActive) {
    if (prevRuntime?.solarActive && prevRuntime.solarEnterStarts.size > 0) {
      for (const [id, pt] of prevRuntime.solarEnterStarts) {
        solarEnterStarts.set(id, pt);
      }
    } else {
      const prevById = new Map(
        (prevRuntime?.nodes ?? []).filter((n) => !n.isGhost).map((n) => [n.id, n]),
      );
      for (const isl of lay.islands) {
        const pn = prevById.get(isl.line);
        solarEnterStarts.set(
          isl.line,
          pn !== undefined ? { x: pn.x, y: pn.y, r: pn.r } : { x: isl.cx, y: isl.cy, r: isl.r },
        );
      }
    }
  }
  const initialSolarIntroElapsed =
    reducedMotion || typeof requestAnimationFrame !== "function"
      ? 99
      : prevRuntime?.solarActive === true
        ? prevRuntime.solarIntroElapsed
        : 0;

  if (prevRuntime !== undefined) {
    destroyCosmosRuntime(prevRuntime);
  }
  const hasShellSky =
    typeof doc.getElementById === "function" && doc.getElementById("solar-sky-backdrop") !== null;
  constViewEl?.classList.toggle("has-shell-sky", hasShellSky);
  constViewEl?.classList.toggle("is-solar-easter", solarActive);
  if (solarActive) {
    constViewEl?.classList.remove("is-solar-leaving");
  }

  const svg = svgEl(doc, "svg", {
    viewBox: `0 0 ${lay.width} ${lay.height}`,
    role: "group",
    "aria-label": "batolin all-lines overview",
  });

  // 1. Cached 180×180 seamless frosted film-grain pattern & per-pebble luminous washes
  const defs = svgEl(doc, "defs", {});
  const grainDefs = buildGrainPatternDefs(doc);
  defs.append(grainDefs.flt, grainDefs.pat);
  svg.append(defs);

  const solarScene =
    solarActive && solarGeom !== null
      ? buildSolarScene(doc, defs, solarGeom, lay.width, lay.height)
      : null;
  if (solarScene !== null) {
    svg.append(solarScene.backLayer);
  }

  /** @type {SVGElement | null} */
  let devSpineLbl = null;
  /** @type {SVGElement | null} */
  let quotaSpineLbl = null;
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
    solarRafId: 0,
    solarActive,
    solarAngles: initialSolarAngles,
    solarSpeedFactor: 1,
    solarIntroElapsed: initialSolarIntroElapsed,
    solarEnterStarts,
    solarDissolve: null,
    solarLastTs: 0,
    solarFadeTimer: 0,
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
      { x: clampX(targetVp.left), y: clampY(targetVp.top - th - 14) },
      { x: clampX(targetVp.left), y: clampY(targetVp.bottom + 14) },
      { x: clampX(targetVp.right - tw), y: clampY(targetVp.top - th - 14) },
      { x: clampX(targetVp.right - tw), y: clampY(targetVp.bottom + 14) },
      { x: pad, y: pad },
      { x: maxX, y: pad },
      { x: pad, y: maxY },
      { x: maxX, y: maxY },
      { x: clampX(vw / 2 - tw / 2), y: pad },
      { x: clampX(vw / 2 - tw / 2), y: maxY },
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
    const inSolar = runtime.solarActive && solarGeom !== null && solarScene !== null;
    let planetOrdinal = 0;
    /** @type {{ id: string, zCam: number, el: SVGElement }[]} */
    const zEntries =
      inSolar && solarScene !== null ? [{ id: "sun", zCam: 0, el: solarScene.sunBodyG }] : [];

    // Smoothly diffuse golden nebula & fine orbital rings in during the opening reveal
    if (inSolar && solarGeom !== null && solarScene !== null) {
      const introT = runtime.solarIntroElapsed;
      if (introT < 2.2) {
        const sunAlpha = smoothstep01(0.1, 0.74, introT);
        const sunScale = 0.84 + 0.16 * (1 - (1 - sunAlpha) ** 3);
        const sunO = projectSolar3D(0, 0, 0, solarGeom);
        solarScene.sunBodyG.style?.setProperty?.("opacity", sunAlpha.toFixed(3));
        solarScene.sunBodyG.setAttribute(
          "transform",
          `translate(${sunO.sx.toFixed(1)} ${sunO.sy.toFixed(1)}) scale(${sunScale.toFixed(3)}) translate(${(-sunO.sx).toFixed(1)} ${(-sunO.sy).toFixed(1)})`,
        );
        const backAlpha = smoothstep01(0.2, 0.96, introT);
        solarScene.backLayer.style?.setProperty?.("opacity", backAlpha.toFixed(3));
      } else {
        solarScene.sunBodyG.style?.removeProperty?.("opacity");
        solarScene.sunBodyG.removeAttribute("transform");
        solarScene.backLayer.style?.removeProperty?.("opacity");
      }
    }

    for (let i = 0; i < runtime.nodes.length; i++) {
      const nd = /** @type {PebbleNodeRuntime} */ (runtime.nodes[i]);
      if (!nd.isGhost) byLine.set(nd.id, nd);

      /** @type {{ x: number, y: number }[]} */
      let poly;
      let contentScale = 1;
      if (inSolar && solarGeom !== null && solarScene !== null) {
        if (nd.isGhost) {
          nd.x = runtime.bounds.right - nd.r - 12;
          nd.y = runtime.bounds.bottom - nd.r - 10;
          poly = buildRegularPolygon(nd.x, nd.y, nd.r, 32);
        } else {
          const k = planetOrdinal++;
          const theta = runtime.solarAngles[k] ?? SOLAR_ORBITS[k]?.phase ?? 0;
          const baseProj = projectSolarPlanet(k, theta, solarGeom, nd.baseR);
          const startPos = runtime.solarEnterStarts.get(nd.id) ?? {
            x: baseProj.x,
            y: baseProj.y,
            r: nd.baseR,
          };
          const tangentRef =
            runtime.solarIntroElapsed < 2.2
              ? projectSolarPlanet(k, theta - 0.34, solarGeom, nd.baseR)
              : baseProj;
          const flight = evalSolarEntranceFlight(
            k,
            startPos,
            baseProj,
            tangentRef,
            runtime.solarIntroElapsed,
          );
          const proj = {
            ...baseProj,
            x: flight.x,
            y: flight.y,
            r: flight.r,
          };
          nd.x = proj.x;
          nd.y = proj.y;
          nd.r = proj.r;
          nd.vx = 0;
          nd.vy = 0;
          contentScale = Math.max(0.55, Math.min(1.18, nd.r / Math.max(1, nd.baseR)));
          poly = buildRegularPolygon(nd.x, nd.y, nd.r, 44);

          const isHiPlanet = runtime.hoveredIdx === i;
          const orbitG = solarScene.orbitGroups[k];
          if (orbitG !== undefined) {
            orbitG.classList.toggle("is-hi", isHiPlanet);
          }

          const bodyG = solarScene.planetBodies[k];
          if (bodyG !== undefined) {
            zEntries.push({ id: `p${k}`, zCam: proj.zCam, el: bodyG });
            const depthOp =
              proj.zCam > 0
                ? Math.max(0.84, 1 - (proj.zCam / Math.max(1, solarGeom.maxR)) * 0.16)
                : 1;
            bodyG.style?.setProperty?.("opacity", depthOp.toFixed(2));
          }

          // Cross-morph daytime frosted Morandi pebble -> dark gold-rimmed obsidian eclipse sphere
          if (flight.morph < 0.99) {
            const dayOp = Math.max(0, 1 - flight.morph).toFixed(3);
            nd.surfaceGroup.removeAttribute("visibility");
            nd.contentGroup.removeAttribute("visibility");
            nd.surfaceGroup.style?.setProperty?.("opacity", dayOp);
            nd.contentGroup.style?.setProperty?.("opacity", dayOp);
          } else {
            nd.surfaceGroup.setAttribute("visibility", "hidden");
            nd.contentGroup.setAttribute("visibility", "hidden");
            nd.surfaceGroup.style?.removeProperty?.("opacity");
            nd.contentGroup.style?.removeProperty?.("opacity");
          }

          // Update 3D blueprint telemetry: polar sightline, vertical plumb, docking reticle, elevation shelf
          const guide = solarScene.planetGuides[k];
          if (guide !== undefined) {
            const isDocking = flight.isDocking;
            guide.polarRay.setAttribute("x2", proj.footX.toFixed(1));
            guide.polarRay.setAttribute("y2", proj.footY.toFixed(1));
            guide.polarRay.classList.toggle("is-hi", isHiPlanet);
            guide.plumb.setAttribute("x1", proj.footX.toFixed(1));
            guide.plumb.setAttribute("y1", proj.footY.toFixed(1));
            guide.plumb.setAttribute("x2", proj.x.toFixed(1));
            guide.plumb.setAttribute("y2", proj.y.toFixed(1));
            guide.plumb.classList.toggle("is-hi", isHiPlanet);
            const retR = isDocking ? 12 : 9.5;
            guide.footRing.setAttribute(
              "d",
              sampleEclipticReticleD(proj.X, proj.Z, retR, solarGeom),
            );
            guide.footRing.classList.toggle("is-hi", isHiPlanet);
            guide.footRing.classList.toggle("is-docking", isDocking);
            const cxL = projectSolar3D(proj.X - retR * 1.45, 0, proj.Z, solarGeom);
            const cxR = projectSolar3D(proj.X + retR * 1.45, 0, proj.Z, solarGeom);
            const czA = projectSolar3D(proj.X, 0, proj.Z - retR * 1.45, solarGeom);
            const czB = projectSolar3D(proj.X, 0, proj.Z + retR * 1.45, solarGeom);
            guide.footCrossH.setAttribute("x1", cxL.sx.toFixed(1));
            guide.footCrossH.setAttribute("y1", cxL.sy.toFixed(1));
            guide.footCrossH.setAttribute("x2", cxR.sx.toFixed(1));
            guide.footCrossH.setAttribute("y2", cxR.sy.toFixed(1));
            guide.footCrossH.classList.toggle("is-hi", isHiPlanet);
            guide.footCrossV.setAttribute("x1", czA.sx.toFixed(1));
            guide.footCrossV.setAttribute("y1", czA.sy.toFixed(1));
            guide.footCrossV.setAttribute("x2", czB.sx.toFixed(1));
            guide.footCrossV.setAttribute("y2", czB.sy.toFixed(1));
            guide.footCrossV.classList.toggle("is-hi", isHiPlanet);

            const midY = (proj.y + proj.footY) * 0.5;
            guide.elevTxt.setAttribute("x", (proj.footX + 8).toFixed(1));
            guide.elevTxt.setAttribute("y", (midY + 3).toFixed(1));
            guide.elevTxt.textContent =
              Math.abs(proj.elevDeg) >= 2 ? `${proj.elevDeg > 0 ? "+" : ""}${proj.elevDeg}°` : "0°";
            guide.elevTxt.classList.toggle("is-hi", isHiPlanet);
            const gOp = flight.guideAlpha < 1 ? flight.guideAlpha.toFixed(3) : "";
            for (const gEl of [
              guide.polarRay,
              guide.plumb,
              guide.footRing,
              guide.footCrossH,
              guide.footCrossV,
              guide.elevTxt,
            ]) {
              if (gOp === "") gEl.style?.removeProperty?.("opacity");
              else gEl.style?.setProperty?.("opacity", gOp);
            }
            guide.homingTrail.setAttribute("d", "");
          }

          // Minimalist obsidian-navy eclipse sphere + live 360° Sun-facing golden crescent rim + external pin-dot callout
          if (nd.solarOrb !== null) {
            const sunP = projectSolar3D(0, 0, 0, solarGeom);
            const sunAngDeg = (Math.atan2(sunP.sy - proj.y, sunP.sx - proj.x) * 180) / Math.PI;
            const rStr = nd.r.toFixed(1);
            nd.solarOrb.group.setAttribute(
              "transform",
              `translate(${proj.x.toFixed(1)} ${proj.y.toFixed(1)})`,
            );
            nd.solarOrb.group.classList.toggle("is-hi", isHiPlanet);
            if (flight.morph < 1) {
              nd.solarOrb.group.style?.setProperty?.("opacity", flight.morph.toFixed(3));
            } else {
              nd.solarOrb.group.style?.removeProperty?.("opacity");
            }
            nd.solarOrb.litGroup.setAttribute("transform", `rotate(${sunAngDeg.toFixed(1)})`);
            nd.solarOrb.body.setAttribute("r", rStr);
            nd.solarOrb.rimGlow.setAttribute("r", rStr);
            nd.solarOrb.rimBase.setAttribute("r", rStr);
            nd.solarOrb.rimSpec.setAttribute("r", rStr);
            if (nd.solarOrb.alertRing !== null) {
              nd.solarOrb.alertRing.setAttribute("r", (nd.r + 6.5).toFixed(1));
            }
            if (nd.solarOrb.alertOuterRing !== null) {
              nd.solarOrb.alertOuterRing.setAttribute("r", (nd.r + 10.5).toFixed(1));
            }
            // Minimal external 45° pin-dot leader callout (`•── Name · N seats`)
            const dir = SOLAR_ORBITS[k]?.calloutDir ?? [1, -1];
            const dx = dir[0];
            const dy = dir[1];
            const anchorR = nd.r + (proj.hasRing ? 9 : 4);
            const x0 = dx * anchorR * 0.72;
            const y0 = dy * anchorR * 0.72;
            const x1 = x0 + dx * 16;
            const y1 = y0 + dy * 16;
            const x2 = x1 + dx * 12;
            nd.solarOrb.calloutDot.setAttribute("cx", x0.toFixed(1));
            nd.solarOrb.calloutDot.setAttribute("cy", y0.toFixed(1));
            nd.solarOrb.calloutLine.setAttribute(
              "d",
              `M ${x0.toFixed(1)} ${y0.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y1.toFixed(1)}`,
            );
            nd.solarOrb.calloutText.setAttribute("x", (x2 + dx * 5).toFixed(1));
            nd.solarOrb.calloutText.setAttribute("y", (y1 + 3.5).toFixed(1));
            nd.solarOrb.calloutText.setAttribute("text-anchor", dx > 0 ? "start" : "end");
            // Keep Solar hover actions (`Jump` + `Edit / Dissolve line`) anchored cleanly under the callout
            const actX = x2 + dx * 5;
            const actY = y1 + 9;
            nd.solarOrb.actionsGroup.setAttribute(
              "transform",
              `translate(${(proj.x + actX).toFixed(1)} ${(proj.y + actY).toFixed(1)})`,
            );
            // Invisible hover bridge spanning from planet edge to action pills so cursor never drops :hover
            const bMinX = Math.min(-actX - nd.r, dx > 0 ? -4 : -72);
            const bMaxX = Math.max(-actX + nd.r, dx > 0 ? 72 : 4);
            const bMinY = Math.min(-actY - nd.r, -20);
            const bMaxY = Math.max(-actY + nd.r, 24);
            nd.solarOrb.actionsBridge.setAttribute("x", bMinX.toFixed(1));
            nd.solarOrb.actionsBridge.setAttribute("y", bMinY.toFixed(1));
            nd.solarOrb.actionsBridge.setAttribute("width", Math.max(16, bMaxX - bMinX).toFixed(1));
            nd.solarOrb.actionsBridge.setAttribute(
              "height",
              Math.max(16, bMaxY - bMinY).toFixed(1),
            );
            const cOp = flight.calloutAlpha < 1 ? flight.calloutAlpha.toFixed(3) : "";
            for (const cEl of [
              nd.solarOrb.calloutLine,
              nd.solarOrb.calloutDot,
              nd.solarOrb.calloutText,
            ]) {
              if (cOp === "") cEl.style?.removeProperty?.("opacity");
              else cEl.style?.setProperty?.("opacity", cOp);
            }
          }

          // True 3D perspective-projected Saturn multi-band translucent champagne-gold Cassini rings
          if (proj.hasRing) {
            const worldR = nd.r / Math.max(0.2, proj.persp);
            const rBandW = worldR * 1.64;
            const rOutW = worldR * 1.92;
            const rInW = worldR * 1.38;
            const tiltR = (-23 * Math.PI) / 180;
            const cosT = Math.cos(tiltR);
            const sinT = Math.sin(tiltR);
            const offX = proj.x - baseProj.x;
            const offY = proj.y - baseProj.y;
            const sampleRing = (/** @type {number} */ rw) => {
              const rPts = [];
              for (let s = 0; s < 64; s++) {
                const a = (s / 64) * Math.PI * 2;
                const rx = rw * Math.cos(a);
                const rz = rw * Math.sin(a);
                const ry = rx * sinT;
                const rxT = rx * cosT;
                const p3 = projectSolar3D(proj.X + rxT, proj.Y + ry, proj.Z + rz, solarGeom);
                rPts.push({ sx: p3.sx + offX, sy: p3.sy + offY, zCam: p3.zCam - proj.zCam });
              }
              return splitFrontBackPaths(rPts, true);
            };
            const bandSplit = sampleRing(rBandW);
            const outSplit = sampleRing(rOutW);
            const inSplit = sampleRing(rInW);
            solarScene.saturnRing.backBand.setAttribute("d", bandSplit.backD);
            solarScene.saturnRing.backOuter.setAttribute("d", outSplit.backD);
            solarScene.saturnRing.backInner.setAttribute("d", inSplit.backD);
            solarScene.saturnRing.frontBand.setAttribute("d", bandSplit.frontD);
            solarScene.saturnRing.frontOuter.setAttribute("d", outSplit.frontD);
            solarScene.saturnRing.frontInner.setAttribute("d", inSplit.frontD);
            const ringOp = smoothstep01(0.42, 0.9, flight.u);
            if (ringOp < 1) {
              solarScene.saturnRing.backG.style?.setProperty?.("opacity", ringOp.toFixed(3));
              solarScene.saturnRing.frontG.style?.setProperty?.("opacity", ringOp.toFixed(3));
            } else {
              solarScene.saturnRing.backG.style?.removeProperty?.("opacity");
              solarScene.saturnRing.frontG.style?.removeProperty?.("opacity");
            }
          }
        }
      } else {
        poly = computePowerVoronoiPebble(i, runtime.nodes, runtime.bounds);
        if (runtime.solarDissolve !== null && !nd.isGhost && nd.baseR > 0) {
          contentScale = Math.max(0.55, Math.min(1, nd.r / nd.baseR));
        }
      }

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
      const contentTx =
        contentScale !== 1
          ? `translate(${contentCx.toFixed(1)} ${contentCy.toFixed(1)}) scale(${contentScale.toFixed(3)})`
          : `translate(${contentCx.toFixed(1)} ${contentCy.toFixed(1)})`;

      if (nd.isGhost) {
        nd.fillPath.setAttribute("d", pathD);
      } else {
        nd.clipPathEl.setAttribute("d", pathD);
        nd.paintGroup.setAttribute("transform", txStr);
        // Generous clickable hit target in Solar mode even for nimble inner Mercury (~17px)
        const hitPoly = inSolar && nd.r < 26 ? buildRegularPolygon(nd.x, nd.y, 26, 28) : poly;
        nd.hitPath.setAttribute(
          "d",
          inSolar && nd.r < 26
            ? polygonToFilletedPath(hitPoly, SOFT_COSMOS_CONFIG.FILLET_MAX)
            : pathD,
        );
      }
      nd.contentGroup.setAttribute("transform", contentTx);

      if (!nd.isGhost) {
        // Fit line label and meta strictly inside the live polygon chord at each text band's midpoint
        const invCScale = contentScale > 0 ? 1 / contentScale : 1;
        if (nd.nameTxt !== null) {
          const chord = polygonChordAtY(
            poly,
            contentCy + (nd.nameY - nd.labelFontPx * 0.32) * contentScale,
          );
          const safeHalf =
            chord !== null
              ? Math.min(contentCx - chord.left, chord.right - contentCx) - 6
              : nd.r * 0.78;
          const maxW = Math.max(40, safeHalf * 2 * invCScale);
          applyFittedSvgText(nd.nameTxt, nd.fullLabel, nd.r, nd.labelFontPx, maxW);
        }
        for (const item of nd.metaItems) {
          const chord = polygonChordAtY(poly, contentCy + (item.y - 3) * contentScale);
          const safeHalf =
            chord !== null
              ? Math.min(contentCx - chord.left, chord.right - contentCx) - 5
              : nd.r * 0.8;
          const maxW = Math.max(40, safeHalf * 2 * invCScale);
          applyFittedSvgText(item.el, item.raw, nd.r, 8.5, maxW, item.trailingSpace);
        }

        // Only draw daytime progress arcs outside Solar mode when real tasks exist
        if (inSolar || nd.loadRatio === null) {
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
            const sx = Math.cos(inEnd) * nd.coreR;
            const sy = nd.coreY + Math.sin(inEnd) * nd.coreR;
            nd.innerSat.setAttribute("d", fourPointStarD(sx, sy, 4.2));
          }
        }
      }
    }

    // True 3D Painter's Algorithm Z-sort (farthest behind Sun -> Sun -> nearest in front of Sun)
    if (inSolar && solarScene !== null && runtime.draggedIdx < 0 && zEntries.length > 0) {
      zEntries.sort((a, b) => b.zCam - a.zCam);
      const nextOrder = zEntries.map((z) => z.id).join(",");
      if (nextOrder !== solarScene.lastZOrder) {
        solarScene.lastZOrder = nextOrder;
        for (const z of zEntries) {
          solarScene.bodiesLayer.append(z.el);
        }
      }
    }

    /** @type {Map<string, CosmosRuntime["resEls"][number]>} */
    const resMap = new Map(runtime.resEls.map((r) => [r.id, r]));
    for (const t of tetherEls) {
      const nd = byLine.get(t.line);
      const re = resMap.get(t.resourceId);
      if (nd === undefined || re === undefined) continue;
      const { sx, sy, tx, ty } = resolveCosmosTetherEndpoints(
        nd.x,
        nd.y,
        nd.r,
        re.x,
        re.y,
        re.w,
        re.h,
      );
      t.sx = sx;
      t.sy = sy;
      t.tx = tx;
      t.ty = ty;
      t.el.setAttribute("d", cosmosTetherPath(sx, sy, tx, ty, t.kind));
    }

    // Keep spine section labels centered beneath their respective cards during and after drags.
    if (devSpineLbl !== null) {
      const devs = runtime.resEls.filter((r) => r.kind === "device");
      if (devs.length > 0) {
        const minX = Math.min(...devs.map((d) => d.x));
        const maxR = Math.max(...devs.map((d) => d.x + d.w));
        const maxB = Math.max(...devs.map((d) => d.y + d.h));
        devSpineLbl.setAttribute("x", ((minX + maxR) / 2).toFixed(1));
        devSpineLbl.setAttribute("y", (maxB + 18).toFixed(1));
      }
    }
    if (quotaSpineLbl !== null) {
      const qts = runtime.resEls.filter((r) => r.kind === "quota");
      if (qts.length > 0) {
        const minX = Math.min(...qts.map((q) => q.x));
        const maxR = Math.max(...qts.map((q) => q.x + q.w));
        const maxB = Math.max(...qts.map((q) => q.y + q.h));
        quotaSpineLbl.setAttribute("x", ((minX + maxR) / 2).toFixed(1));
        quotaSpineLbl.setAttribute("y", (maxB + 18).toFixed(1));
      }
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

  const stopSolarLoop = () => {
    if (runtime.solarRafId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(runtime.solarRafId);
      runtime.solarRafId = 0;
    }
    runtime.solarLastTs = 0;
  };

  const startSolarLoop = () => {
    if (
      !runtime.solarActive ||
      reducedMotion ||
      !isCosmosVisible() ||
      runtime.solarRafId !== 0 ||
      typeof requestAnimationFrame !== "function"
    ) {
      return;
    }
    runtime.solarLastTs = 0;
    const tickSolar = (/** @type {number} */ ts) => {
      if (!runtime.solarActive || !isCosmosVisible()) {
        stopSolarLoop();
        return;
      }
      const validTs = typeof ts === "number" && Number.isFinite(ts);
      const rawDt =
        !validTs || runtime.solarLastTs === 0 ? 1 / 60 : (ts - runtime.solarLastTs) / 1000;
      const dt = Math.min(0.05, Math.max(0.001, rawDt));
      if (validTs) runtime.solarLastTs = ts;
      if (runtime.solarIntroElapsed < 10) {
        runtime.solarIntroElapsed += dt;
      }

      // Smoothly ramp Keplerian revolution after lock-in; brake immediately on hover or grab so hover actions stay rock-steady
      const introOrbitRamp = smoothstep01(1.5, 2.15, runtime.solarIntroElapsed);
      if (runtime.draggedIdx >= 0 || runtime.hoveredIdx >= 0) {
        runtime.solarSpeedFactor = 0;
      } else {
        runtime.solarSpeedFactor +=
          (introOrbitRamp - runtime.solarSpeedFactor) * Math.min(1, dt * 3.5);
      }

      if (runtime.solarSpeedFactor > 0.002) {
        for (let k = 0; k < SOLAR_ORBITS.length; k++) {
          const period = SOLAR_ORBITS[k]?.periodSec ?? 120;
          const omega = (Math.PI * 2) / period;
          runtime.solarAngles[k] =
            (runtime.solarAngles[k] ?? 0) - omega * dt * runtime.solarSpeedFactor;
        }
      }
      syncGeometryFrame();
      runtime.solarRafId = requestAnimationFrame(tickSolar);
    };
    runtime.solarRafId = requestAnimationFrame(tickSolar);
  };

  /**
   * Permanently dissolves the one-time Solar System Easter egg on the first drag of any planet:
   * - Emits the dragged planet's viewport origin so the starry sky ebbs away radially outward;
   * - Cross-morphs the dragged planet immediately under the pointer while rippling the other 7
   *   planets smoothly back to their daytime Morandi pebble sizes and Voronoi formation.
   * @param {number} draggedIndex
   */
  const dismissSolarMode = (draggedIndex) => {
    if (!runtime.solarActive) return;
    const draggedNode = runtime.nodes[draggedIndex];
    let originX = "50%";
    let originY = "50%";
    if (draggedNode !== undefined) {
      const sr =
        typeof svg.getBoundingClientRect === "function" ? svg.getBoundingClientRect() : null;
      const winW = win?.innerWidth ?? 0;
      const winH = win?.innerHeight ?? 0;
      if (sr !== null && sr.width > 0 && sr.height > 0 && winW > 0 && winH > 0) {
        const px = sr.left + (draggedNode.x / Math.max(1, lay.width)) * sr.width;
        const py = sr.top + (draggedNode.y / Math.max(1, lay.height)) * sr.height;
        originX = `${Math.max(0, Math.min(100, (px / winW) * 100)).toFixed(1)}%`;
        originY = `${Math.max(0, Math.min(100, (py / winH) * 100)).toFixed(1)}%`;
      } else {
        originX = `${Math.max(0, Math.min(100, (draggedNode.x / Math.max(1, lay.width)) * 100)).toFixed(1)}%`;
        originY = `${Math.max(0, Math.min(100, (draggedNode.y / Math.max(1, lay.height)) * 100)).toFixed(1)}%`;
      }
    }

    ctx.onDismissSolarEaster?.({ originX, originY });
    runtime.solarActive = false;
    stopSolarLoop();
    constViewEl?.style?.setProperty?.("--solar-dissolve-x", originX);
    constViewEl?.style?.setProperty?.("--solar-dissolve-y", originY);
    constViewEl?.classList.remove("is-solar-easter");

    // Unwrap planets from 3D Z-sorted body containers back into standard Power-Voronoi layers
    const canAnimateDissolve = !reducedMotion && typeof requestAnimationFrame === "function";
    for (let i = 0; i < runtime.nodes.length; i++) {
      const n = runtime.nodes[i];
      if (n === undefined || n.isGhost) continue;
      n.surfaceGroup.removeAttribute("visibility");
      n.contentGroup.removeAttribute("visibility");
      n.solarOrb?.actionsGroup.remove();
      if (canAnimateDissolve) {
        n.surfaceGroup.style?.setProperty?.("opacity", "0");
        n.contentGroup.style?.setProperty?.("opacity", "0");
        n.outerGroup.style?.setProperty?.("opacity", "0");
      } else {
        n.surfaceGroup.style?.removeProperty?.("opacity");
        n.contentGroup.style?.removeProperty?.("opacity");
        n.outerGroup.style?.removeProperty?.("opacity");
        if (n.solarOrb !== null) n.solarOrb.group.classList.add("is-solar-fading");
      }
      orbitsLayer.append(n.outerGroup);
      surfacesLayer.append(n.surfaceGroup);
      islandsLayer.append(n.ig);
    }
    if (draggedNode !== undefined && !draggedNode.isGhost) {
      surfacesLayer.append(draggedNode.surfaceGroup);
      islandsLayer.append(draggedNode.ig);
    }

    const spanX = Math.max(1, runtime.bounds.right - runtime.bounds.left);
    const spanY = Math.max(1, runtime.bounds.bottom - runtime.bounds.top);
    if (!canAnimateDissolve) {
      if (solarScene !== null) {
        solarScene.backLayer.classList.add("is-solar-fading");
        solarScene.sunBodyG.classList.add("is-solar-fading");
        solarScene.saturnRing.backG.classList.add("is-solar-fading");
        solarScene.saturnRing.frontG.classList.add("is-solar-fading");
        if (runtime.solarFadeTimer !== 0) clearTimeout(runtime.solarFadeTimer);
        runtime.solarFadeTimer = Number(
          setTimeout(() => {
            runtime.solarFadeTimer = 0;
            solarScene.backLayer.remove();
            solarScene.bodiesLayer.remove();
          }, 660),
        );
      }
      for (let i = 0; i < runtime.nodes.length; i++) {
        const n = runtime.nodes[i];
        if (n === undefined) continue;
        n.r = n.baseR;
        const padX = Math.min(n.r + 4, spanX * 0.45);
        const padY = Math.min(n.r + 4, spanY * 0.45);
        n.x = Math.max(runtime.bounds.left + padX, Math.min(runtime.bounds.right - padX, n.x));
        n.y = Math.max(runtime.bounds.top + padY, Math.min(runtime.bounds.bottom - padY, n.y));
        n.vx = 0;
        n.vy = 0;
        n.pinned = i === draggedIndex;
      }
      syncGeometryFrame();
      return;
    }

    constViewEl?.classList.add("is-solar-leaving");
    if (solarScene !== null) {
      solarScene.backLayer.classList.add("is-solar-fading");
    }
    const dayByLine = new Map(lay.islands.map((isl) => [isl.line, { x: isl.cx, y: isl.cy }]));
    const epiX = draggedNode?.x ?? runtime.centerX;
    const epiY = draggedNode?.y ?? runtime.centerY;
    let maxDist = 260;
    for (const n of runtime.nodes) {
      if (n.isGhost) continue;
      maxDist = Math.max(maxDist, Math.hypot(n.x - epiX, n.y - epiY));
    }
    /** @type {Map<string, { fromR: number, toR: number, dayX: number, dayY: number, delay: number }>} */
    const dissolveItems = new Map();
    for (let i = 0; i < runtime.nodes.length; i++) {
      const n = runtime.nodes[i];
      if (n === undefined) continue;
      const padX = Math.min(n.baseR + 4, spanX * 0.45);
      const padY = Math.min(n.baseR + 4, spanY * 0.45);
      n.x = Math.max(runtime.bounds.left + padX, Math.min(runtime.bounds.right - padX, n.x));
      n.y = Math.max(runtime.bounds.top + padY, Math.min(runtime.bounds.bottom - padY, n.y));
      n.vx = 0;
      n.vy = 0;
      n.pinned = i === draggedIndex;
      if (n.isGhost) continue;
      const dayPt = runtime.solarEnterStarts.get(n.id) ?? dayByLine.get(n.id) ?? { x: n.x, y: n.y };
      const dist = Math.hypot(n.x - epiX, n.y - epiY);
      dissolveItems.set(n.id, {
        fromR: n.r,
        toR: n.baseR,
        dayX: Math.max(runtime.bounds.left + padX, Math.min(runtime.bounds.right - padX, dayPt.x)),
        dayY: Math.max(runtime.bounds.top + padY, Math.min(runtime.bounds.bottom - padY, dayPt.y)),
        delay: i === draggedIndex ? 0 : Math.min(0.28, (dist / maxDist) * 0.28),
      });
    }
    runtime.solarDissolve = {
      elapsed: 0,
      duration: 1.08,
      draggedIdx: draggedIndex,
      items: dissolveItems,
    };
    pendingPersist = true;
    syncGeometryFrame();
    wakePhysics();
  };

  if (typeof doc.addEventListener === "function") {
    const onVisChange = () => {
      if (doc.hidden === true) {
        stopPhysicsLoop();
        stopSolarLoop();
      } else if (runtime.solarActive && !reducedMotion) {
        startSolarLoop();
      }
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
      runtime.solarActive ||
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
      const dissolve = runtime.solarDissolve;
      if (dissolve !== null) {
        const stepDt = Math.min(0.05, Math.max(0.001, dt));
        dissolve.elapsed += stepDt;
        // Fade blueprint rings & SOL slightly ahead of the receding starry sky so dark stamps never sit on daylight
        const sceneAlpha = Math.max(0, 1 - smoothstep01(0.02, 0.54, dissolve.elapsed));
        const calloutFade = Math.max(0, 1 - smoothstep01(0.0, 0.24, dissolve.elapsed)).toFixed(3);
        if (solarScene !== null) {
          const saStr = sceneAlpha.toFixed(3);
          solarScene.backLayer.style?.setProperty?.("opacity", saStr);
          solarScene.sunBodyG.style?.setProperty?.("opacity", saStr);
          solarScene.saturnRing.backG.style?.setProperty?.("opacity", saStr);
          solarScene.saturnRing.frontG.style?.setProperty?.("opacity", saStr);
        }
        for (let i = 0; i < runtime.nodes.length; i++) {
          const n = runtime.nodes[i];
          if (n === undefined || n.isGhost) continue;
          const item = dissolve.items.get(n.id);
          if (item === undefined) continue;
          const isDraggedOrigin = i === dissolve.draggedIdx;
          const itemDur = isDraggedOrigin ? 0.44 : 0.78;
          const p = Math.max(0, Math.min(1, (dissolve.elapsed - item.delay) / itemDur));
          const ease = 1 - (1 - p) ** 3;
          n.r = item.fromR + (item.toR - item.fromR) * ease;
          // Gently steer the other 7 pebbles back toward their natural daytime layout while respecting repulsion
          if (i !== runtime.draggedIdx && !n.pinned && p < 0.96) {
            const pull = 3.8 * stepDt * (1 - p * 0.45);
            n.vx += (item.dayX - n.x) * pull;
            n.vy += (item.dayY - n.y) * pull;
          }
          const dayAlpha = smoothstep01(0.08, 0.88, p);
          const dayStr = dayAlpha.toFixed(3);
          n.surfaceGroup.style?.setProperty?.("opacity", dayStr);
          n.contentGroup.style?.setProperty?.("opacity", dayStr);
          n.outerGroup.style?.setProperty?.("opacity", dayStr);
          if (n.solarOrb !== null) {
            const orbAlpha = Math.max(0, 1 - smoothstep01(0.02, 0.62, p));
            n.solarOrb.group.style?.setProperty?.("opacity", orbAlpha.toFixed(3));
            n.solarOrb.group.setAttribute(
              "transform",
              `translate(${n.x.toFixed(1)} ${n.y.toFixed(1)})`,
            );
            const rStr = n.r.toFixed(1);
            n.solarOrb.body.setAttribute("r", rStr);
            n.solarOrb.rimGlow.setAttribute("r", rStr);
            n.solarOrb.rimBase.setAttribute("r", rStr);
            n.solarOrb.rimSpec.setAttribute("r", rStr);
            n.solarOrb.calloutLine.style?.setProperty?.("opacity", calloutFade);
            n.solarOrb.calloutDot.style?.setProperty?.("opacity", calloutFade);
            n.solarOrb.calloutText.style?.setProperty?.("opacity", calloutFade);
          }
        }
        if (dissolve.elapsed >= dissolve.duration) {
          for (const n of runtime.nodes) {
            if (n.isGhost) continue;
            n.r = n.baseR;
            n.surfaceGroup.style?.removeProperty?.("opacity");
            n.contentGroup.style?.removeProperty?.("opacity");
            n.outerGroup.style?.removeProperty?.("opacity");
          }
          solarScene?.backLayer.remove();
          solarScene?.bodiesLayer.remove();
          constViewEl?.classList.remove("is-solar-leaving");
          runtime.solarDissolve = null;
        }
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
      if (settled && runtime.solarDissolve === null) {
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

  // 3. Lower Shared Physical Machines & Quota Pools Spine (freely draggable cards with live tethers)
  const resLayer = svgEl(doc, "g", { class: "c-layer-resources" });
  /** @type {{ nm: SVGElement, fullName: string, sub: SVGElement, fullSub: string, maxW: number }[]} */
  const resTextJobs = [];
  if (lay.devices.length > 0) {
    const minX = Math.min(...lay.devices.map((d) => d.x));
    const maxR = Math.max(...lay.devices.map((d) => d.x + d.w));
    const maxB = Math.max(...lay.devices.map((d) => d.y + d.h));
    const dl = svgEl(doc, "text", {
      x: (minX + maxR) / 2,
      y: maxB + 18,
      "text-anchor": "middle",
      class: "c-spine-lbl",
    });
    dl.textContent = "Shared devices";
    svg.append(dl);
    devSpineLbl = dl;
  }
  if (lay.quotas.length > 0) {
    const minX = Math.min(...lay.quotas.map((q) => q.x));
    const maxR = Math.max(...lay.quotas.map((q) => q.x + q.w));
    const maxB = Math.max(...lay.quotas.map((q) => q.y + q.h));
    const ql = svgEl(doc, "text", {
      x: (minX + maxR) / 2,
      y: maxB + 18,
      "text-anchor": "middle",
      class: "c-spine-lbl",
    });
    ql.textContent = "Shared account quotas";
    svg.append(ql);
    quotaSpineLbl = ql;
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
    const fullSub =
      res.kind === "device"
        ? `${res.lines.length} ${lineUnit} · ${res.sub}`
        : `${quotaSub} · ${res.lines.length} ${lineUnit}`;
    sub.textContent = visible(fullSub);
    rg.append(sub);
    resTextJobs.push({ nm, fullName: res.label, sub, fullSub, maxW: Math.max(72, res.w - 37) });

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
      kind: res.kind,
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

  // 4. Layered Bounded Soft-Body Morandi Pebbles (plus true 3D Z-sorted bodies layer while Solar mode is active)
  const islandsLayer = runtime.islandsLayer;
  if (solarScene !== null) {
    svg.append(solarScene.bodiesLayer, orbitsLayer, surfacesLayer, islandsLayer);
  } else {
    svg.append(orbitsLayer, surfacesLayer, islandsLayer);
  }

  const prevNodesById = new Map((prevRuntime?.nodes ?? []).map((n) => [n.id, n]));

  lay.islands.forEach((isl, islIdx) => {
    const prevNd = prevNodesById.get(isl.line);
    const isCur = isl.line === ctx.currentLine;

    let failedCount = 0;
    let blockedOnlyCount = 0;
    for (const s of isl.seats) {
      if (isForeignSeat(s, ctx.me ?? "")) continue;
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
    const lv = /** @type {(typeof PEBBLE_LIGHT_VARIANTS)[number]} */ (
      PEBBLE_LIGHT_VARIANTS[islIdx % PEBBLE_LIGHT_VARIANTS.length]
    );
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
      tabindex: "0",
      role: "group",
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
    const span = Math.ceil(isl.r * 1.35);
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
    /** @type {PebbleNodeRuntime["solarOrb"]} */
    let solarOrb = null;
    if (solarScene !== null && solarScene.planetBodies[islIdx] !== undefined) {
      surfaceGroup.setAttribute("visibility", "hidden");
      const orbG = svgEl(doc, "g", { class: "c-solar-layer c-solar-orb" });
      const litGroup = svgEl(doc, "g", { class: "c-solar-orb-lit" });
      const orbBody = svgEl(doc, "circle", {
        cx: 0,
        cy: 0,
        r: isl.r,
        fill: "url(#c-solar-eclipse-body)",
        class: "c-solar-eclipse-body",
      });
      const orbRimGlow = svgEl(doc, "circle", {
        cx: 0,
        cy: 0,
        r: isl.r,
        fill: "none",
        stroke: "url(#c-solar-eclipse-rim-glow)",
        filter: "url(#c-solar-gold-bloom)",
        class: "c-solar-eclipse-rim-glow",
      });
      const orbRimBase = svgEl(doc, "circle", {
        cx: 0,
        cy: 0,
        r: isl.r,
        fill: "none",
        stroke: "url(#c-solar-eclipse-rim-full)",
        class: "c-solar-eclipse-rim",
      });
      const orbRimSpec = svgEl(doc, "circle", {
        cx: 0,
        cy: 0,
        r: isl.r,
        fill: "none",
        stroke: "url(#c-solar-eclipse-rim-spec)",
        class: "c-solar-eclipse-rim-spec",
      });
      litGroup.append(orbBody, orbRimGlow, orbRimBase, orbRimSpec);

      const alertRing = hasBadge
        ? svgEl(doc, "circle", {
            cx: 0,
            cy: 0,
            r: isl.r + 6.5,
            filter: "url(#c-solar-gold-bloom)",
            class: hasFail ? "c-solar-alert-ring is-fail" : "c-solar-alert-ring",
          })
        : null;
      const alertOuterRing = hasBadge
        ? svgEl(doc, "circle", {
            cx: 0,
            cy: 0,
            r: isl.r + 10.5,
            class: hasFail ? "c-solar-alert-ring-outer is-fail" : "c-solar-alert-ring-outer",
          })
        : null;
      const calloutLine = svgEl(doc, "path", { class: "c-solar-callout-line" });
      const calloutDot = svgEl(doc, "circle", { r: 2, class: "c-solar-callout-dot" });
      const calloutText = svgEl(doc, "text", { class: "c-solar-callout-lbl" });
      const shortName = visible(
        clip(
          isl.displayName && isl.displayName !== "" && isl.displayName !== isl.line
            ? isl.displayName
            : isl.line,
          18,
        ),
      );
      const seatCountText = `${isl.seats.length} ${isl.seats.length === 1 ? "seat" : "seats"}`;
      const nameSpan = svgEl(doc, "tspan", { class: "c-solar-callout-name" });
      nameSpan.textContent = shortName;
      const metaSpan = svgEl(doc, "tspan", { class: "c-solar-callout-meta" });
      const alertSuffix =
        failedCount > 0
          ? ` · ${failedCount} failed`
          : blockedOnlyCount > 0
            ? ` · ${blockedOnlyCount} blocked`
            : "";
      metaSpan.textContent = ` · ${seatCountText}${alertSuffix}`;
      calloutText.append(nameSpan, metaSpan);
      if (alertOuterRing !== null) orbG.append(alertOuterRing);
      if (alertRing !== null) orbG.append(alertRing);
      orbG.append(litGroup, calloutLine, calloutDot, calloutText);

      // Hover-revealed Solar quick actions (`Jump` + `Edit / Manage / Dissolve line`) mounted inside `ig`
      const canEditSolarLine = isl.canEdit !== false && typeof ctx.onEditProject === "function";
      const solarDirX = SOLAR_ORBITS[islIdx]?.calloutDir[0] ?? 1;
      const actionsGroup = svgEl(doc, "g", { class: "c-solar-actions" });
      const actionsBridge = svgEl(doc, "rect", { class: "c-solar-actions-bridge" });
      actionsGroup.append(actionsBridge);
      const actBtnH = 18;
      const jumpW = 44;
      const editW = 22;
      const actTotalW = canEditSolarLine ? jumpW + 4 + editW : jumpW;
      const actBaseX = solarDirX > 0 ? 0 : -actTotalW;
      const solarLineLabel =
        isl.displayName && isl.displayName !== "" && isl.displayName !== isl.line
          ? `${quoted(isl.displayName)} (${isl.line})`
          : isl.line;
      const sqBtn = svgEl(doc, "g", {
        class: "c-isl-quick c-solar-quick-btn cc-quick-btn",
        tabindex: "0",
        role: "button",
        "aria-label": visible(`Jump to seat on line ${solarLineLabel}`),
      });
      sqBtn.append(
        svgEl(doc, "rect", { x: actBaseX, y: 0, width: jumpW, height: actBtnH, rx: actBtnH / 2 }),
      );
      const sqTxt = svgEl(doc, "text", {
        x: actBaseX + jumpW / 2,
        y: actBtnH - 5.2,
        "text-anchor": "middle",
      });
      sqTxt.textContent = "Jump";
      sqBtn.append(sqTxt);
      sqBtn.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      sqBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        hideTip();
        ctx.onQuickDispatchLine(isl.line, sqBtn);
      });
      sqBtn.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        e.stopPropagation();
        hideTip();
        ctx.onQuickDispatchLine(isl.line, sqBtn);
      });
      actionsGroup.append(sqBtn);

      if (canEditSolarLine) {
        const seBtn = svgEl(doc, "g", {
          class: "c-isl-quick c-solar-quick-btn c-isl-edit",
          tabindex: "0",
          role: "button",
          "aria-label": visible(`Edit or dissolve line ${solarLineLabel}`),
        });
        const seX = actBaseX + jumpW + 4;
        seBtn.append(
          svgEl(doc, "rect", { x: seX, y: 0, width: editW, height: actBtnH, rx: actBtnH / 2 }),
        );
        appendSvgIcon(doc, seBtn, "edit", seX + 5.75, 3.6, 10.5, "c-isl-edit-ic");
        seBtn.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          e.preventDefault();
        });
        seBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onEditProject?.(isl.line);
        });
        seBtn.addEventListener("keydown", (e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          hideTip();
          ctx.onEditProject?.(isl.line);
        });
        actionsGroup.append(seBtn);
      }

      solarOrb = {
        group: orbG,
        litGroup,
        body: orbBody,
        rimGlow: orbRimGlow,
        rimBase: orbRimBase,
        rimSpec: orbRimSpec,
        alertRing,
        alertOuterRing,
        calloutLine,
        calloutDot,
        calloutText,
        actionsGroup,
        actionsBridge,
      };

      const bodyWrap = /** @type {SVGElement} */ (solarScene.planetBodies[islIdx]);
      const isSaturn = SOLAR_ORBITS[islIdx]?.hasRing === true;
      if (isSaturn) {
        bodyWrap.append(
          solarScene.saturnRing.backG,
          outerGroup,
          orbG,
          surfaceGroup,
          solarScene.saturnRing.frontG,
          ig,
        );
      } else {
        bodyWrap.append(outerGroup, orbG, surfaceGroup, ig);
      }
    } else {
      surfacesLayer.append(surfaceGroup);
    }

    const hitPath = svgEl(doc, "path", { class: "c-pebble-hit" });
    ig.append(hitPath);

    // 4c. Island Interior (glowing seat arcs + non-color geometric state cues)
    const effVpW = rawVpW > 0 ? rawVpW : vpW;
    const effVpH = rawVpH > 0 ? rawVpH : vpH;
    const cosmosSvgScale = Math.min(
      effVpW / Math.max(1, lay.width),
      effVpH / Math.max(1, lay.height),
    );
    const glyphScale =
      cosmosSvgScale > 0 && cosmosSvgScale < 1 ? Math.min(1.85, 1 / cosmosSvgScale) : 1;
    const contentGroup = svgEl(doc, "g", { class: "c-isl-content" });
    if (solarScene !== null && solarScene.planetBodies[islIdx] !== undefined) {
      contentGroup.setAttribute("visibility", "hidden");
    }
    const {
      coreY,
      coreR,
      nameY,
      metaY,
      labelFontPx,
      fullLabel,
      fullMeta,
      nameTxt,
      metaTxt,
      metaItems,
      innerRelay,
      innerHi,
      innerSat,
    } = renderStarIslandInterior({
      doc,
      defs,
      contentGroup,
      isl,
      hue,
      orbitColor,
      hasFail,
      hasBadge,
      failedCount,
      blockedOnlyCount,
      glyphScale,
      canEditProj: isl.canEdit !== false && typeof ctx.onEditProject === "function",
      onQuickDispatchLine: ctx.onQuickDispatchLine,
      ...(ctx.onEditProject === undefined ? {} : { onEditProject: ctx.onEditProject }),
      hideTip,
    });

    ig.append(contentGroup);
    if (solarOrb !== null) {
      ig.append(solarOrb.actionsGroup);
    }
    const ariaHasName = Boolean(
      isl.displayName && isl.displayName !== "" && isl.displayName !== isl.line,
    );
    const ariaBadgeBits = [];
    if (failedCount > 0) ariaBadgeBits.push(`${failedCount} failed`);
    if (blockedOnlyCount > 0) ariaBadgeBits.push(`${blockedOnlyCount} blocked`);
    const ariaName = `Line ${ariaHasName ? `${quoted(isl.displayName)} (${isl.line})` : isl.line} — ${fullMeta}${ariaBadgeBits.length > 0 ? ` · ${ariaBadgeBits.join(" · ")}` : ""}, press Enter to open`;
    ig.setAttribute("aria-label", visible(ariaName));
    if (solarScene === null || solarScene.planetBodies[islIdx] === undefined) {
      islandsLayer.append(ig);
    }

    const nodeIdx = pebbleNodes.length;
    const restoredPinned =
      prevNd !== undefined ? prevNd.pinned : (ctx.savedPositions?.has(isl.line) ?? false);
    const bSpanX = Math.max(1, lay.bounds.right - lay.bounds.left);
    const bSpanY = Math.max(1, lay.bounds.bottom - lay.bounds.top);
    const nPadX = Math.min(isl.r + 4, bSpanX * 0.45);
    const nPadY = Math.min(isl.r + 4, bSpanY * 0.45);
    const clampNodeX = (/** @type {number} */ v) =>
      Math.max(lay.bounds.left + nPadX, Math.min(lay.bounds.right - nPadX, v));
    const clampNodeY = (/** @type {number} */ v) =>
      Math.max(lay.bounds.top + nPadY, Math.min(lay.bounds.bottom - nPadY, v));
    /** @type {PebbleNodeRuntime} */
    const nd = {
      id: isl.line,
      isGhost: false,
      x: prevNd !== undefined ? clampNodeX(prevNd.x) : isl.cx,
      y: prevNd !== undefined ? clampNodeY(prevNd.y) : isl.cy,
      vx: prevNd !== undefined ? prevNd.vx : 0,
      vy: prevNd !== undefined ? prevNd.vy : 0,
      r: isl.r,
      baseR: isl.r,
      pinned: restoredPinned,
      pinOrder: prevNd !== undefined ? prevNd.pinOrder : 0,
      hueKey,
      loadRatio,
      hasFail,
      failedCount,
      blockedOnlyCount,
      workingCount: isl.workingCount,
      fullLabel,
      fullMeta,
      labelFontPx,
      nameY,
      metaY,
      nameTxt,
      metaTxt,
      metaItems,
      ig,
      surfaceGroup,
      clipPathEl,
      paintGroup,
      solarOrb,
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
    // WebKit fires `lostpointercapture` (with buttons=0) when `dismissSolarMode` reparents `ig`
    // out of `solarScene.bodiesLayer` into `islandsLayer`; keep tracking via window listeners!
    let suppressLostCapture = false;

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
        if (runtime.solarActive) {
          suppressLostCapture = true;
          dismissSolarMode(nodeIdx);
          try {
            ig.setPointerCapture?.(e.pointerId);
          } catch {
            // Window listeners continue tracking seamlessly if re-capture is unavailable
          }
        }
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
        syncGeometryFrame();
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
      suppressLostCapture = false;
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
      if (!runtime.solarActive) {
        if (ig.nextSibling !== null) islandsLayer.append(ig);
        if (surfaceGroup.nextSibling !== null) surfacesLayer.append(surfaceGroup);
      }
      if (
        typeof (/** @type {{ focus?: (o?: FocusOptions) => void }} */ (ig).focus) === "function"
      ) {
        /** @type {{ focus: (o?: FocusOptions) => void }} */ (ig).focus({ preventScroll: true });
      }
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
      if (suppressLostCapture) return;
      if (!isSpuriousLostCapture(e, activePointerId)) onDragCancel();
    });

    const hasCustomName = Boolean(
      isl.displayName && isl.displayName !== "" && isl.displayName !== isl.line,
    );
    const islTipTitle = `${hasCustomName ? `${quoted(isl.displayName)} (${isl.line})` : isl.line} · ${isl.mode}${isl.team ? " · team" : ""}${isl.pending ? " · not on the hub yet" : ""}`;
    const seatUnit = isl.seats.length === 1 ? "seat" : "seats";
    const tipStatusBits = [`${isl.seats.length} ${seatUnit}`, `${isl.workingCount} working`];
    if (failedCount > 0) tipStatusBits.push(`${failedCount} failed`);
    if (blockedOnlyCount > 0) tipStatusBits.push(`${blockedOnlyCount} blocked`);
    const aboutPrefix =
      typeof isl.about === "string" && isl.about.trim() !== ""
        ? `${quoted(clip(isl.about, 110))}${isl.canEdit === false ? " (from the line's owner)" : ""} — `
        : "";
    const islTipSub = `${aboutPrefix}${tipStatusBits.join(" · ")}. Click to open or drag to reposition.`;
    ig.addEventListener("mouseenter", () => {
      runtime.hoveredIdx = nodeIdx;
      runtime.hoverFocus = `line:${isl.line}`;
      surfaceGroup.classList.add("is-hover");
      outerGroup.classList.add("is-hover");
      applySpotlight();
      ctx.onFocusChange(`line:${isl.line}`);
      if (runtime.solarActive) {
        if (reducedMotion) syncGeometryFrame();
      } else if (!reducedMotion) {
        wakePhysics();
      }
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
      if (runtime.solarActive) {
        if (reducedMotion) syncGeometryFrame();
      } else if (!reducedMotion) {
        wakePhysics();
      }
    });
    ig.addEventListener("focusin", () => {
      runtime.hoveredIdx = nodeIdx;
      runtime.hoverFocus = `line:${isl.line}`;
      surfaceGroup.classList.add("is-hover");
      outerGroup.classList.add("is-hover");
      applySpotlight();
      ctx.onFocusChange(`line:${isl.line}`);
      if (runtime.solarActive) {
        if (reducedMotion) syncGeometryFrame();
      } else if (!reducedMotion) {
        wakePhysics();
      }
    });
    ig.addEventListener("focusout", (e) => {
      const next = /** @type {Node | null} */ (e.relatedTarget);
      if (next !== null && typeof ig.contains === "function" && ig.contains(next)) return;
      surfaceGroup.classList.remove("is-hover");
      outerGroup.classList.remove("is-hover");
      if (runtime.hoveredIdx === nodeIdx) runtime.hoveredIdx = -1;
      if (runtime.hoverFocus === `line:${isl.line}`) runtime.hoverFocus = null;
      applySpotlight();
      ctx.onFocusChange(runtime.pinnedFocus);
      if (runtime.solarActive) {
        if (reducedMotion) syncGeometryFrame();
      } else if (!reducedMotion) {
        wakePhysics();
      }
    });
    ig.addEventListener("keydown", (e) => {
      if (e.target !== ig) return;
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      e.stopPropagation();
      hideTip();
      const ib = ig.getBoundingClientRect();
      ctx.onSelectLine(isl.line, { cx: ib.left + ib.width / 2, cy: ib.top + ib.height / 2 });
    });
  });

  // 5. Compact "+ New line" Dashed Soft Pebble Island
  if (lay.addGhost !== null && typeof ctx.onCreateProject === "function") {
    const gh = lay.addGhost;
    const prevGhost = prevNodesById.get("__add_ghost__");
    const gg = svgEl(doc, "g", {
      class: "c-island c-ghost-island",
      "data-cosmos-add": "1",
      tabindex: "0",
      role: "button",
      "aria-label": "New line",
    });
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
    const gSpanX = Math.max(1, lay.bounds.right - lay.bounds.left);
    const gSpanY = Math.max(1, lay.bounds.bottom - lay.bounds.top);
    const gPadX = Math.min(gh.r + 4, gSpanX * 0.45);
    const gPadY = Math.min(gh.r + 4, gSpanY * 0.45);
    const ghostNd = {
      id: "__add_ghost__",
      isGhost: true,
      x:
        prevGhost !== undefined
          ? Math.max(lay.bounds.left + gPadX, Math.min(lay.bounds.right - gPadX, prevGhost.x))
          : gh.cx,
      y:
        prevGhost !== undefined
          ? Math.max(lay.bounds.top + gPadY, Math.min(lay.bounds.bottom - gPadY, prevGhost.y))
          : gh.cy,
      vx: prevGhost !== undefined ? prevGhost.vx : 0,
      vy: prevGhost !== undefined ? prevGhost.vy : 0,
      r: gh.r,
      baseR: gh.r,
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
      metaItems: [],
      ig: gg,
      surfaceGroup: dummyGroup,
      clipPathEl: dummyEl,
      paintGroup: dummyGroup,
      solarOrb: null,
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
    gg.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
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
      if (runtime.solarActive) {
        if (reducedMotion) syncGeometryFrame();
      } else if (!reducedMotion) {
        wakePhysics();
      }
    }
  });

  // Pre-settle initial un-persisted mount OR any compressed/overlapping edge pair (skip while in Solar Easter mode)
  const needsOverlapRelax =
    !runtime.solarActive && hasOverlappingCosmosPebbles(pebbleNodes, lay.bounds);
  if (
    !runtime.solarActive &&
    ((prevRuntime === undefined &&
      (ctx.savedPositions?.size ?? 0) === 0 &&
      pebbleNodes.length > 1) ||
      needsOverlapRelax)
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
    } else if (needsOverlapRelax) {
      pendingPersist = true;
    }
  }

  /** @type {{ add?: boolean, line?: string | null, sub?: string | null } | null} */
  let preservedFocus = null;
  const prevActive = /** @type {Element | null} */ (doc.activeElement ?? null);
  if (
    prevActive !== null &&
    typeof stageEl.contains === "function" &&
    stageEl.contains(prevActive) &&
    typeof prevActive.closest === "function"
  ) {
    if (prevActive.closest('[data-cosmos-add="1"]') !== null) {
      preservedFocus = { add: true };
    } else {
      const islNode = prevActive.closest("[data-const-line]");
      if (islNode !== null) {
        const sub = prevActive.classList?.contains("cc-quick-btn")
          ? ".cc-quick-btn"
          : prevActive.classList?.contains("c-isl-edit")
            ? ".c-isl-edit"
            : null;
        preservedFocus = { line: islNode.getAttribute("data-const-line"), sub };
      }
    }
  }

  COSMOS_RUNTIMES.set(stageEl, runtime);
  stageEl.replaceChildren(svg);
  for (const job of resTextJobs) {
    applyFittedSvgText(job.nm, job.fullName, 0, 10.5, job.maxW);
    applyFittedSvgText(job.sub, job.fullSub, 0, 9, job.maxW);
  }
  syncGeometryFrame();
  applySpotlight();

  if (preservedFocus !== null) {
    /** @type {Element | null} */
    let nextFocusEl = null;
    if (preservedFocus.add) {
      nextFocusEl = svg.querySelector('[data-cosmos-add="1"]');
    } else if (typeof preservedFocus.line === "string" && preservedFocus.line !== "") {
      const nextIsl =
        [...svg.querySelectorAll("[data-const-line]")].find(
          (el) => el.getAttribute("data-const-line") === preservedFocus.line,
        ) ?? null;
      nextFocusEl =
        nextIsl !== null && preservedFocus.sub
          ? (nextIsl.querySelector(preservedFocus.sub) ?? nextIsl)
          : nextIsl;
    }
    const focusFn =
      nextFocusEl !== null
        ? /** @type {{ focus?: (o?: FocusOptions) => void }} */ (
            /** @type {unknown} */ (nextFocusEl)
          ).focus
        : undefined;
    if (typeof focusFn === "function") {
      focusFn.call(nextFocusEl, { preventScroll: true });
    }
  }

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

  if (runtime.solarActive) {
    if (!reducedMotion) startSolarLoop();
  } else if (
    !reducedMotion &&
    pebbleNodes.some((n) => Math.hypot(n.vx, n.vy) >= SOFT_COSMOS_CONFIG.SLEEP_VEL)
  ) {
    wakePhysics();
  }
}
