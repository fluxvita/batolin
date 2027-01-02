// Star-Island Interior Renderer: pure glowing seat arcs + non-color geometric state glyphs.
// Zero solid circle seat dots, zero black octagons, zero dashed inner circles.
// Pure SVG DOM construction — zero string-to-HTML, zero blur filters, 100% CSP safe.

import { isSeatOffline, svgEl, visualCols } from "./canvas-shared.js";
import { arcPathD, fitPebbleLabel, splitIslandMetaBits, stateClass } from "./graph.js";
import { appendSvgIcon } from "./icons.js";
import { quoted, visible } from "./text.js";
import { t as say } from "./words-board.js";

const BUSY_ORANGE = "#E06D34";
const BLOCKED_AMBER = "#B45309";
const FAILED_RED = "#DC2626";

/**
 * Generates a crisp concave 4-point sparkle star path around `(cx, cy)` with tip radius `r`.
 * Uses inward quadratic Bezier curves so tips remain sharp across 3px..8px sizes.
 * @param {number} cx
 * @param {number} cy
 * @param {number} r
 * @returns {string}
 */
export function fourPointStarD(cx, cy, r) {
  const w = r * 0.09;
  const f = (/** @type {number} */ v) => v.toFixed(2);
  return [
    `M ${f(cx)} ${f(cy - r)}`,
    `Q ${f(cx + w)} ${f(cy - w)} ${f(cx + r)} ${f(cy)}`,
    `Q ${f(cx + w)} ${f(cy + w)} ${f(cx)} ${f(cy + r)}`,
    `Q ${f(cx - w)} ${f(cy + w)} ${f(cx - r)} ${f(cy)}`,
    `Q ${f(cx - w)} ${f(cy - w)} ${f(cx)} ${f(cy - r)}`,
    "Z",
  ].join(" ");
}

/**
 * Classifies a seat's visual runtime state for island seat arcs and non-color state shapes.
 * Keeps `failed`, `blocked`, `working`, `waiting`, and `idle` distinct, and aligns `"working"`
 * strictly with `stateClass(obj["state"]) === "working"` so rendered busy arcs always equal `"N busy"`.
 * @param {Record<string, unknown>} obj
 * @returns {"failed" | "blocked" | "working" | "waiting" | "idle"}
 */
export function seatVisualState(obj) {
  const st = stateClass(obj["state"]);
  if (st === "failed" || st === "start_failed") return "failed";
  if (st === "blocked") return "blocked";
  if (st === "working") return "working";
  const rawState = String(obj["state"] ?? "").toLowerCase();
  const hasWait = typeof obj["waiting_for"] === "string" && obj["waiting_for"].trim() !== "";
  const hasLiveInstance = typeof obj["instance"] === "string" && obj["instance"] !== "";
  const isWaitingUnknown = st === "unknown" && (isSeatOffline(obj, st) || !hasLiveInstance);
  if (
    st === "starting" ||
    st === "stopped" ||
    st === "offline" ||
    isWaitingUnknown ||
    rawState === "offline" ||
    rawState === "waiting" ||
    rawState === "sleeping" ||
    rawState === "suspended" ||
    hasWait
  ) {
    return "waiting";
  }
  return "idle";
}

/** @param {Record<string, unknown>[]} seats */
function sortSeatsByUrgency(seats) {
  const rank = { failed: 0, blocked: 1, working: 2, waiting: 3, idle: 4 };
  return [...seats].sort((a, b) => {
    const ra = rank[seatVisualState(a)];
    const rb = rank[seatVisualState(b)];
    if (ra !== rb) return ra - rb;
    return String(a["seat"] ?? "").localeCompare(String(b["seat"] ?? ""));
  });
}

/**
 * Classifies an island's arc layout tier purely by seat count:
 * - Tier 1 (0..2 seats): center sparkle emblem + 0..2 symmetric side crescent slots
 * - Tier 2 (3..7 seats): center sparkle emblem + single glowing arc ring
 * - Tier 3 (8+ seats):   center sparkle emblem + dual concentric staggered arc rings
 *
 * @param {Record<string, unknown>[]} seats
 * @returns {{ tier: 1 | 2 | 3, seats: Record<string, unknown>[] }}
 */
export function classifyInteriorTier(seats) {
  /** @type {1 | 2 | 3} */
  const tier = seats.length <= 2 ? 1 : seats.length <= 7 ? 2 : 3;
  return { tier, seats: sortSeatsByUrgency(seats) };
}

/**
 * Appends a legible geometric `×` cross glyph (for failed seats) with a bright contrast halo
 * so it reads clearly at 1x scale in both color and greyscale.
 * @param {Document} doc
 * @param {SVGElement} parent
 * @param {number} x
 * @param {number} y
 * @param {number} halfSpan
 * @param {string} stroke
 */
function appendCrossPaths(doc, parent, x, y, halfSpan, stroke) {
  const f = (/** @type {number} */ v) => v.toFixed(2);
  const d = `M ${f(x - halfSpan)} ${f(y - halfSpan)} L ${f(x + halfSpan)} ${f(y + halfSpan)} M ${f(x + halfSpan)} ${f(y - halfSpan)} L ${f(x - halfSpan)} ${f(y + halfSpan)}`;
  parent.append(
    svgEl(doc, "path", {
      d,
      fill: "none",
      stroke: "#FFFFFF",
      "stroke-width": "4.4",
      "stroke-opacity": "0.92",
      "stroke-linecap": "round",
    }),
    svgEl(doc, "path", {
      d,
      fill: "none",
      stroke,
      "stroke-width": "2.35",
      "stroke-linecap": "round",
    }),
  );
}

/**
 * Appends a legible geometric `!` exclamation glyph (for blocked seats — tapered filled wedge
 * stem + diamond tick, zero `<circle>`) sized to remain clearly readable across 1..12+ line
 * overview densities in both color and greyscale.
 * @param {Document} doc
 * @param {SVGElement} parent
 * @param {number} x
 * @param {number} y
 * @param {number} halfH
 * @param {string} stroke
 */
function appendExclamationPaths(doc, parent, x, y, halfH, stroke) {
  const f = (/** @type {number} */ v) => v.toFixed(2);
  const stemTop = y - halfH;
  const stemBot = y + halfH * 0.16;
  const wTop = Math.max(2.35, halfH * 0.43);
  const wBot = Math.max(1.25, halfH * 0.23);
  const stemD = [
    `M ${f(x - wTop)} ${f(stemTop + 0.85)}`,
    `Q ${f(x)} ${f(stemTop - 0.55)} ${f(x + wTop)} ${f(stemTop + 0.85)}`,
    `L ${f(x + wBot)} ${f(stemBot)}`,
    `Q ${f(x)} ${f(stemBot + 0.45)} ${f(x - wBot)} ${f(stemBot)}`,
    "Z",
  ].join(" ");
  const tickY = y + halfH * 0.78;
  const tw = Math.max(2.1, halfH * 0.39);
  const tickD = `M ${f(x)} ${f(tickY - tw)} L ${f(x + tw)} ${f(tickY)} L ${f(x)} ${f(tickY + tw)} L ${f(x - tw)} ${f(tickY)} Z`;
  parent.append(
    svgEl(doc, "path", {
      d: stemD,
      fill: stroke,
      stroke: "#FFFFFF",
      "stroke-width": "1.25",
      "stroke-opacity": "0.95",
      "stroke-linejoin": "round",
    }),
    svgEl(doc, "path", {
      d: tickD,
      fill: stroke,
      stroke: "#FFFFFF",
      "stroke-width": "1.15",
      "stroke-opacity": "0.95",
      "stroke-linejoin": "round",
    }),
  );
}

/**
 * Renders one seat slot around the island core using distinct non-color geometry per state:
 * - `failed`  -> `×` cross (`data-seat-shape="cross"`)
 * - `blocked` -> `!` exclamation (`data-seat-shape="exclamation"`)
 * - `working` -> thick solid glowing arc + midpoint 4-point spark (`data-seat-shape="solid-arc"`)
 * - `waiting` -> dashed dim arc (`data-seat-shape="dashed-arc"`)
 * - `idle`    -> slim plain smooth arc (`data-seat-shape="open-arc"`)
 *
 * @param {Document} doc
 * @param {SVGElement} parent
 * @param {number} cx
 * @param {number} cy
 * @param {number} r
 * @param {number} startRad
 * @param {number} endRad
 * @param {"failed" | "blocked" | "working" | "waiting" | "idle"} st
 * @param {{ hi: string, orbit: string }} hue
 * @param {{ idleWidth: number, busyWidth: number, exHalfH?: number, crossHalf?: number }} widths
 * @param {string} seatLabel
 */
function appendSeatArc(doc, parent, cx, cy, r, startRad, endRad, st, hue, widths, seatLabel) {
  const midRad = (startRad + endRad) / 2;
  const mx = cx + Math.cos(midRad) * r;
  const my = cy + Math.sin(midRad) * r;

  if (st === "failed" || st === "blocked") {
    const isFail = st === "failed";
    const grp = svgEl(doc, "g", {
      class: `c-seat-arc ${isFail ? "is-fail" : "is-blocked"}`,
      "data-seat-arc": seatLabel,
      "data-seat-state": st,
      "data-seat-shape": isFail ? "cross" : "exclamation",
    });
    if (isFail) {
      appendCrossPaths(doc, grp, mx, my, widths.crossHalf ?? 4.1, FAILED_RED);
    } else {
      appendExclamationPaths(doc, grp, mx, my, widths.exHalfH ?? 5.6, BLOCKED_AMBER);
    }
    parent.append(grp);
    return;
  }

  const isBusy = st === "working";
  const isWait = st === "waiting";
  const stroke = isBusy ? BUSY_ORANGE : isWait ? hue.orbit : hue.hi;
  const strokeWidth = isBusy
    ? widths.busyWidth
    : isWait
      ? Math.max(1.35, widths.idleWidth * 0.78)
      : Math.max(1.5, widths.idleWidth * 0.85);
  const strokeOpacity = isBusy ? "0.96" : isWait ? "0.48" : "0.76";
  const shape = isBusy ? "solid-arc" : isWait ? "dashed-arc" : "open-arc";

  if (isBusy) {
    const grp = svgEl(doc, "g", {
      class: "c-seat-arc is-busy",
      "data-seat-arc": seatLabel,
      "data-seat-state": st,
      "data-seat-shape": shape,
    });
    grp.append(
      svgEl(doc, "path", {
        d: arcPathD(cx, cy, r, startRad, endRad),
        fill: "none",
        stroke,
        "stroke-width": strokeWidth.toFixed(2),
        "stroke-opacity": strokeOpacity,
        "stroke-linecap": "round",
      }),
      svgEl(doc, "path", {
        d: fourPointStarD(mx, my, 3.1),
        fill: "#FFFFFF",
        stroke: BUSY_ORANGE,
        "stroke-width": "0.8",
        class: "c-arc-spark",
      }),
    );
    parent.append(grp);
    return;
  }

  parent.append(
    svgEl(doc, "path", {
      d: arcPathD(cx, cy, r, startRad, endRad),
      fill: "none",
      stroke,
      "stroke-width": strokeWidth.toFixed(2),
      "stroke-opacity": strokeOpacity,
      "stroke-linecap": "round",
      ...(isWait ? { "stroke-dasharray": "2.2 2.4" } : {}),
      class: `c-seat-arc${isWait ? " is-wait" : ""}`,
      "data-seat-arc": seatLabel,
      "data-seat-state": st,
      "data-seat-shape": shape,
    }),
  );
}

/**
 * @param {Document} doc
 * @param {SVGElement} parent
 * @param {number} cx
 * @param {number} cy
 * @param {number} r
 * @param {Record<string, unknown>[]} seats
 * @param {{ hi: string, orbit: string }} hue
 * @param {{ idleWidth: number, busyWidth: number, gapDeg: number, startOffsetRad?: number, exHalfH?: number, crossHalf?: number }} opts
 */
function appendSeatArcRing(doc, parent, cx, cy, r, seats, hue, opts) {
  const n = seats.length;
  if (n === 0) return;
  const slotRad = (Math.PI * 2) / n;
  const gapRad = Math.min(slotRad * 0.42, (opts.gapDeg * Math.PI) / 180);
  const arcSpan = Math.max(0.14, slotRad - gapRad);
  const baseStart = opts.startOffsetRad ?? -Math.PI / 2 - arcSpan / 2;
  for (let i = 0; i < n; i++) {
    const s = /** @type {Record<string, unknown>} */ (seats[i]);
    appendSeatArc(
      doc,
      parent,
      cx,
      cy,
      r,
      baseStart + i * slotRad,
      baseStart + i * slotRad + arcSpan,
      seatVisualState(s),
      hue,
      {
        idleWidth: opts.idleWidth,
        busyWidth: opts.busyWidth,
        ...(opts.exHalfH === undefined ? {} : { exHalfH: opts.exHalfH }),
        ...(opts.crossHalf === undefined ? {} : { crossHalf: opts.crossHalf }),
      },
      String(s["seat"] ?? ""),
    );
  }
}

/**
 * Appends the crisp white 4-point center sparkle emblem on a subtle depth wash.
 * @param {Document} doc
 * @param {SVGElement} defs
 * @param {SVGElement} parent
 * @param {string} safeId
 * @param {number} cy
 * @param {number} starR
 * @param {number} poolR
 * @param {{ depth: string }} hue
 */
function appendCenterSparkle(doc, defs, parent, safeId, cy, starR, poolR, hue) {
  const poolId = `c-core-pool-${safeId}`;
  if (defs.querySelector(`#${poolId}`) === null) {
    const rg = svgEl(doc, "radialGradient", { id: poolId, cx: "50%", cy: "50%", r: "50%" });
    rg.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": hue.depth, "stop-opacity": "0.24" }),
      svgEl(doc, "stop", { offset: "65%", "stop-color": hue.depth, "stop-opacity": "0.08" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": hue.depth, "stop-opacity": "0" }),
    );
    defs.append(rg);
  }
  parent.append(
    svgEl(doc, "circle", {
      cx: 0,
      cy,
      r: poolR,
      fill: `url(#${poolId})`,
      class: "c-nebula-veil",
    }),
    svgEl(doc, "path", {
      d: fourPointStarD(0, cy, starR),
      fill: "#FFFFFF",
      "fill-opacity": "0.98",
      stroke: hue.depth,
      "stroke-opacity": "0.26",
      "stroke-width": "0.55",
      class: "c-star-glyph is-emblem",
    }),
  );
}

/**
 * Renders the disjoint upper seat-arc zone + lower title/meta/badge + hover-revealed Jump pill
 * inside one Star Island's `contentGroup`.
 *
 * @param {{
 *   doc: Document,
 *   defs: SVGElement,
 *   contentGroup: SVGElement,
 *   isl: {
 *     line: string, displayName?: string, r: number,
 *     mode: "star" | "mesh", hubName: string | null,
 *     seats: Record<string, unknown>[],
 *     workingCount: number, waitCount: number,
 *   },
 *   hue: { fillA: string, orbit: string, hi: string, depth: string },
 *   orbitColor: string,
 *   hasFail: boolean,
 *   hasBadge: boolean,
 *   failedCount: number,
 *   blockedOnlyCount: number,
 *   glyphScale?: number,
 *   canEditProj: boolean,
 *   onQuickDispatchLine: (line: string, triggerEl?: Element | null) => void,
 *   onEditProject?: (line: string) => void,
 *   hideTip: () => void,
 * }} opts
 */
export function renderStarIslandInterior(opts) {
  const {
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
    canEditProj,
  } = opts;

  const R = isl.r;
  const isSmall = R <= 62;
  const labelFontPx = isSmall ? 10.5 : 12;
  const gScale = Math.max(1, Math.min(1.85, opts.glyphScale ?? 1));
  const exHalfH = Math.min(9.2, 5.6 * gScale);
  const crossHalf = Math.min(6.6, 4.1 * gScale);
  const alertPad = Math.round(exHalfH * 1.18 * 10) / 10;
  const { tier, seats: orderedSeats } = classifyInteriorTier(isl.seats);
  const hasAlertGlyph = orderedSeats.some((s) => {
    const st = seatVisualState(s);
    return st === "failed" || st === "blocked";
  });

  const hasDistinctTitle = Boolean(
    isl.displayName && isl.displayName !== "" && isl.displayName !== isl.line,
  );
  // Align "N busy" count strictly with rendered working arcs so text and graphics never disagree;
  // when `displayName` is set (0058), keep fixed `<line>` paired right below it so `<line>` is never hidden.
  const busyCount =
    isl.seats.length > 0
      ? isl.seats.filter((s) => seatVisualState(s) === "working").length
      : isl.workingCount;
  const metaBits = [
    ...(hasDistinctTitle ? [isl.line] : []),
    say("ov.seatsCount", { count: isl.seats.length }),
  ];
  if (busyCount > 0) metaBits.push(say("ov.poolBusy", { count: busyCount }));
  if (isl.waitCount > 0) {
    metaBits.push(say("interior.needsYou", { count: isl.waitCount }));
  }
  const fullMeta = metaBits.join(" · ");
  const metaLines = splitIslandMetaBits(metaBits);
  const twoLineMeta = metaLines.length > 1;
  const metaLineStep = 10;
  const metaExtraH = twoLineMeta ? metaLineStep : 0;

  // Keep upper seat-arc graphics strictly above lower title/meta/badge bands (zero overlap)
  const maxUpperR = Math.floor(
    R * (twoLineMeta ? (hasBadge ? 0.32 : 0.38) : hasBadge ? 0.35 : 0.42),
  );
  const coreY = twoLineMeta
    ? -Math.round(R * (hasBadge ? 0.37 : 0.29))
    : isSmall
      ? hasBadge
        ? -Math.round(R * 0.34)
        : -Math.round(R * 0.24)
      : hasBadge
        ? -Math.round(R * 0.33)
        : -Math.round(R * 0.25);
  let visualExtentR = 7;
  let relayR = Math.min(maxUpperR, Math.max(15, Math.round(R * 0.32)));

  const celGroup = svgEl(doc, "g", {
    class: `c-isl-celestial is-tier-${tier}`,
    "data-interior-tier": String(tier),
  });
  const safeId = isl.line.replace(/[^a-zA-Z0-9_-]/g, "_");

  if (tier === 1) {
    const arcR = 13;
    const halfSpanRad = ((45 / 2) * Math.PI) / 180;
    appendCenterSparkle(doc, defs, celGroup, safeId, coreY, 6, 10, hue);

    if (orderedSeats.length === 1) {
      const s0 = /** @type {Record<string, unknown>} */ (orderedSeats[0]);
      appendSeatArc(
        doc,
        celGroup,
        0,
        coreY,
        arcR,
        -halfSpanRad,
        halfSpanRad,
        seatVisualState(s0),
        hue,
        { idleWidth: 2, busyWidth: 2.75, exHalfH, crossHalf },
        String(s0["seat"] ?? ""),
      );
    } else if (orderedSeats.length === 2) {
      const s0 = /** @type {Record<string, unknown>} */ (orderedSeats[0]);
      const s1 = /** @type {Record<string, unknown>} */ (orderedSeats[1]);
      appendSeatArc(
        doc,
        celGroup,
        0,
        coreY,
        arcR,
        Math.PI - halfSpanRad,
        Math.PI + halfSpanRad,
        seatVisualState(s0),
        hue,
        { idleWidth: 2, busyWidth: 2.75, exHalfH, crossHalf },
        String(s0["seat"] ?? ""),
      );
      appendSeatArc(
        doc,
        celGroup,
        0,
        coreY,
        arcR,
        -halfSpanRad,
        halfSpanRad,
        seatVisualState(s1),
        hue,
        { idleWidth: 2, busyWidth: 2.75, exHalfH, crossHalf },
        String(s1["seat"] ?? ""),
      );
    }
    visualExtentR = hasAlertGlyph ? Math.max(9.4, alertPad) : 7.5;
    relayR = 16;
  } else if (tier === 2) {
    const glyphPad = hasAlertGlyph ? alertPad : 2.5;
    const ringR = Math.min(
      Math.max(10.5, maxUpperR - glyphPad),
      Math.max(13, Math.round(R * (hasBadge ? 0.21 : 0.25))),
    );
    appendCenterSparkle(doc, defs, celGroup, safeId, coreY, 5.5, 9.5, hue);
    appendSeatArcRing(doc, celGroup, 0, coreY, ringR, orderedSeats, hue, {
      idleWidth: 2,
      busyWidth: 2.85,
      gapDeg: 15,
      exHalfH,
      crossHalf,
    });
    visualExtentR = ringR + glyphPad;
    relayR = Math.min(maxUpperR, ringR + 4);
  } else {
    const glyphPad = hasAlertGlyph ? alertPad : 2.5;
    const outerCount = Math.ceil(orderedSeats.length / 2);
    const rOuter = Math.max(
      twoLineMeta ? 19.5 : 20.5,
      Math.min(
        maxUpperR - (hasAlertGlyph ? Math.ceil(glyphPad * 0.52) : 0),
        Math.round(R * (twoLineMeta ? 0.28 : 0.31)),
      ),
    );
    const rInner = Math.max(11.5, rOuter - 8.5);
    appendCenterSparkle(doc, defs, celGroup, safeId, coreY, 5.4, 9.5, hue);
    // Urgency-sorted seats (failed ×, blocked !, working) render on the wider outer ring first
    appendSeatArcRing(doc, celGroup, 0, coreY, rOuter, orderedSeats.slice(0, outerCount), hue, {
      idleWidth: 1.9,
      busyWidth: 2.75,
      gapDeg: 16,
      exHalfH,
      crossHalf,
    });
    appendSeatArcRing(doc, celGroup, 0, coreY, rInner, orderedSeats.slice(outerCount), hue, {
      idleWidth: 1.85,
      busyWidth: 2.6,
      gapDeg: 16,
      exHalfH,
      crossHalf,
      startOffsetRad: -Math.PI / 2 + Math.PI / Math.max(1, orderedSeats.length - outerCount),
    });
    visualExtentR = rOuter + glyphPad;
    relayR = Math.min(maxUpperR, rOuter + 2);
  }

  contentGroup.append(celGroup);

  // Enclosed inner load relay (star satellite path, zero solid dot)
  const innerRelay = svgEl(doc, "g", { class: "c-isl-inner-relay" });
  const innerHi = svgEl(doc, "path", {
    fill: "none",
    stroke: orbitColor,
    "stroke-width": 2.2,
    "stroke-linecap": "round",
    class: "c-inner-orbit-hi",
  });
  const innerSat = svgEl(doc, "path", {
    fill: orbitColor,
    stroke: hue.fillA,
    "stroke-width": "0.85",
    class: "c-inner-orbit-sat",
  });
  innerRelay.append(innerHi, innerSat);
  contentGroup.append(innerRelay);

  // Disjoint Lower Bands: guaranteed clearance below upper seat arcs while keeping title/meta
  // near the pebble's wider middle chord so names & meta do not truncate early.
  const badgeH = hasBadge ? (isSmall ? 14 : 15) : 0;
  const btnH = isSmall ? 15 : 16;
  const upperBottomY = coreY + visualExtentR;
  const minNameY = Math.ceil(upperBottomY + (hasBadge ? 8 : 10) + labelFontPx * 0.72);
  const reserveBelowName =
    12 + metaExtraH + (hasBadge ? badgeH + 5 : 0) + btnH + (twoLineMeta ? 8 : 7);
  const maxSafeNameY = Math.round(R - reserveBelowName);
  const targetRatio = twoLineMeta ? (hasBadge ? 0.1 : 0.14) : hasBadge ? 0.14 : 0.18;
  const nameY = Math.max(
    Math.ceil(upperBottomY + 9),
    Math.min(maxSafeNameY, Math.max(Math.round(R * targetRatio), minNameY)),
  );
  const metaY = nameY + (twoLineMeta ? 12.5 : isSmall ? 12 : 13);
  const lastMetaY = metaY + metaExtraH;
  const badgeY = Math.round(lastMetaY + 4);
  const btnY = hasBadge ? badgeY + badgeH + 4 : Math.round(lastMetaY + (isSmall ? 5 : 6));

  const displayLabel = hasDistinctTitle ? quoted(isl.displayName) : isl.line;
  const nameTxt = svgEl(doc, "text", {
    x: 0,
    y: nameY,
    "text-anchor": "middle",
    class: `c-isl-name${isSmall ? " is-sm" : ""}`,
  });
  nameTxt.textContent = visible(fitPebbleLabel(displayLabel, R, labelFontPx));
  contentGroup.append(nameTxt);

  const metaTxt = svgEl(doc, "text", {
    x: 0,
    y: metaY,
    "text-anchor": "middle",
    class: "c-isl-meta",
  });
  /** @type {{ el: SVGElement, raw: string, y: number, trailingSpace: boolean }[]} */
  const metaItems = [];
  if (twoLineMeta) {
    for (let mi = 0; mi < metaLines.length; mi++) {
      const lineStr = metaLines[mi] ?? "";
      const lineY = metaY + mi * metaLineStep;
      const trailingSpace = mi < metaLines.length - 1;
      const tsp = svgEl(doc, "tspan", { x: 0, y: lineY });
      tsp.textContent = `${visible(lineStr)}${trailingSpace ? " " : ""}`;
      metaTxt.append(tsp);
      metaItems.push({ el: tsp, raw: lineStr, y: lineY, trailingSpace });
    }
  } else {
    metaTxt.textContent = visible(fullMeta);
    metaItems.push({ el: metaTxt, raw: fullMeta, y: metaY, trailingSpace: false });
  }
  contentGroup.append(metaTxt);

  if (hasBadge) {
    const badgeParts = [];
    if (failedCount > 0) badgeParts.push(say("ov.countFailed", { count: failedCount }));
    if (blockedOnlyCount > 0) badgeParts.push(say("ov.countBlocked", { count: blockedOnlyCount }));
    const badgeText = badgeParts.join(" · ");
    const badgeW = Math.min(
      Math.round(R * 1.66),
      Math.max(46, Math.ceil(visualCols(badgeText) * 5.4 + 14)),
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
    const bt = svgEl(doc, "text", { x: 0, y: badgeY + badgeH - 4, "text-anchor": "middle" });
    bt.textContent = badgeText;
    bg.append(bt);
    contentGroup.append(bg);
  }

  // Hover/focus/touch-revealed quick actions capsule (hidden at rest on fine pointer)
  const actionsGroup = svgEl(doc, "g", { class: "c-isl-actions" });
  const qx = canEditProj ? -32 : -21;
  const lineLabel = hasDistinctTitle ? `${displayLabel} (${isl.line})` : isl.line;
  const qBtn = svgEl(doc, "g", {
    class: "c-isl-quick cc-quick-btn",
    tabindex: "0",
    role: "button",
    "aria-label": visible(say("interior.jumpAria", { line: lineLabel })),
  });
  qBtn.append(svgEl(doc, "rect", { x: qx, y: btnY, width: 42, height: btnH, rx: btnH / 2 }));
  const qt = svgEl(doc, "text", { x: qx + 21, y: btnY + btnH - 4.8, "text-anchor": "middle" });
  qt.textContent = say("interior.jumpBtn");
  qBtn.append(qt);
  qBtn.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    e.preventDefault();
  });
  qBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    opts.hideTip();
    opts.onQuickDispatchLine(isl.line, qBtn);
  });
  qBtn.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    e.stopPropagation();
    opts.hideTip();
    opts.onQuickDispatchLine(isl.line, qBtn);
  });
  actionsGroup.append(qBtn);

  if (canEditProj) {
    const eBtn = svgEl(doc, "g", {
      class: "c-isl-quick c-isl-edit",
      tabindex: "0",
      role: "button",
      "aria-label": visible(say("interior.editAria", { line: lineLabel })),
    });
    eBtn.append(svgEl(doc, "rect", { x: qx + 46, y: btnY, width: 20, height: btnH, rx: btnH / 2 }));
    appendSvgIcon(doc, eBtn, "edit", qx + 51, btnY + 2.8, 10.5, "c-isl-edit-ic");
    eBtn.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      e.preventDefault();
    });
    eBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      opts.hideTip();
      opts.onEditProject?.(isl.line);
    });
    eBtn.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      e.stopPropagation();
      opts.hideTip();
      opts.onEditProject?.(isl.line);
    });
    actionsGroup.append(eBtn);
  }
  contentGroup.append(actionsGroup);

  return {
    coreY,
    coreR: relayR,
    nameY,
    metaY,
    labelFontPx,
    fullLabel: displayLabel,
    fullMeta,
    nameTxt,
    metaTxt,
    metaItems,
    innerRelay,
    innerHi,
    innerSat,
  };
}
