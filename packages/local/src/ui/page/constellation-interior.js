// Star-Island Interior Renderer: "Loose Seats as Arcs · Groups as Linked Constellations"
// Zero solid circle seat dots, zero black octagons, zero dashed inner circles.
// Pure SVG DOM construction — zero string-to-HTML, zero blur filters, 100% CSP safe.

import { svgEl } from "./canvas-shared.js";
import { arcPathD, fitPebbleLabel, seatTitle, stateClass } from "./graph.js";
import { appendSvgIcon } from "./icons.js";
import { visible } from "./text.js";

const BUSY_ORANGE = "#E06D34";
const BLOCKED_AMBER = "#C2410C";
const FAILED_RED = "#DC2626";
const MAX_LINKED_STARS = 7;

/**
 * Generates a crisp concave 4-point sparkle star path around `(cx, cy)` with tip radius `r`.
 * Uses inward quadratic Bezier curves so tips remain sharp across 4px..8px sizes.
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
 * Named astronomical constellation templates for group sizes 1..7.
 * Index 0 is always the alpha lead star (hub or primary group seat).
 * Normalized coordinates live in `[-1, 1] x [-1, 1]` with open, readable obtuse angles.
 *
 * @param {number} count
 * @param {"star" | "mesh"} mode
 * @returns {{ key: string, name: string, pts: [number, number][], edges: [number, number][] }}
 */
export function getConstellationTemplate(count, mode) {
  const n = Math.max(1, Math.min(MAX_LINKED_STARS, count));
  if (n === 1) {
    return { key: "solis", name: "Solis", pts: [[0, 0]], edges: [] };
  }
  if (n === 2) {
    return {
      key: "gemini",
      name: "Gemini",
      pts: [
        [-0.48, -0.44],
        [0.5, 0.42],
      ],
      edges: [[0, 1]],
    };
  }
  if (n === 3) {
    if (mode === "mesh") {
      return {
        key: "triangulum",
        name: "Triangulum",
        pts: [
          [-0.06, -0.66],
          [-0.64, 0.46],
          [0.66, 0.36],
        ],
        edges: [
          [0, 1],
          [1, 2],
          [2, 0],
        ],
      };
    }
    return {
      key: "orion",
      name: "Orion",
      pts: [
        [-0.68, 0.28],
        [0.02, -0.04],
        [0.68, -0.34],
      ],
      edges: [
        [0, 1],
        [1, 2],
      ],
    };
  }
  if (n === 4) {
    return {
      key: "lyra",
      name: "Lyra",
      pts: [
        [-0.54, -0.54],
        [0.14, -0.2],
        [0.62, 0.26],
        [-0.24, 0.6],
      ],
      edges: [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 1],
      ],
    };
  }
  if (n === 5) {
    if (mode === "mesh") {
      return {
        key: "cassiopeia",
        name: "Cassiopeia",
        pts: [
          [-0.84, -0.24],
          [-0.42, 0.34],
          [0.02, -0.14],
          [0.46, 0.36],
          [0.84, -0.3],
        ],
        edges: [
          [0, 1],
          [1, 2],
          [2, 3],
          [3, 4],
        ],
      };
    }
    return {
      key: "lyra",
      name: "Lyra",
      pts: [
        [-0.26, -0.48],
        [-0.76, 0.16],
        [-0.1, 0.56],
        [0.44, 0.36],
        [0.66, -0.42],
      ],
      edges: [
        [0, 1],
        [0, 2],
        [2, 3],
        [3, 4],
        [0, 4],
      ],
    };
  }
  if (n === 6) {
    return {
      key: "cygnus",
      name: "Cygnus",
      pts: [
        [-0.08, -0.76],
        [0.0, -0.1],
        [0.1, 0.72],
        [-0.76, 0.08],
        [0.76, -0.22],
        [-0.46, -0.46],
      ],
      edges: [
        [0, 1],
        [1, 2],
        [3, 1],
        [1, 4],
        [5, 0],
      ],
    };
  }
  return {
    key: "ursa_major",
    name: "Ursa Major",
    pts: [
      [-0.86, -0.34],
      [-0.44, -0.48],
      [-0.04, -0.24],
      [0.24, 0.04],
      [0.74, -0.08],
      [0.64, 0.52],
      [0.16, 0.54],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [5, 6],
      [6, 3],
    ],
  };
}

/**
 * Classifies a seat's visual runtime state for constellation stars and glowing arcs.
 * Keeps `failed`, `blocked`, `working`, `waiting`, and `idle` distinct so every critical state
 * can carry its own non-color geometric shape cue.
 * @param {Record<string, unknown>} obj
 * @returns {"failed" | "blocked" | "working" | "waiting" | "idle"}
 */
export function seatVisualState(obj) {
  const st = stateClass(obj["state"]);
  if (st === "failed" || st === "start_failed") return "failed";
  if (st === "blocked") return "blocked";
  if (st === "working" || st === "starting") return "working";
  const rawState = String(obj["state"] ?? "").toLowerCase();
  const hasWait = typeof obj["waiting_for"] === "string" && obj["waiting_for"].trim() !== "";
  if (
    st === "offline" ||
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

/** @param {string} a @param {string} b */
export function pairKey(a, b) {
  return a < b ? `${a}<->${b}` : `${b}<->${a}`;
}

/**
 * Extracts optional group membership from a seat state object (`signals.group` or `group`).
 * Supports either a plain group ID string or `{ id, name }`.
 * @param {Record<string, unknown>} obj
 * @returns {{ id: string, name: string } | null}
 */
export function seatGroup(obj) {
  const sig = /** @type {Record<string, unknown> | undefined} */ (obj["signals"]);
  const raw = sig?.["group"] ?? obj["group"];
  if (typeof raw === "string") {
    const id = raw.trim();
    return id !== "" ? { id, name: id } : null;
  }
  if (raw !== null && typeof raw === "object") {
    const g = /** @type {Record<string, unknown>} */ (raw);
    const id = typeof g["id"] === "string" ? g["id"].trim() : "";
    if (id === "") return null;
    const name = typeof g["name"] === "string" && g["name"].trim() !== "" ? g["name"].trim() : id;
    return { id, name };
  }
  return null;
}

/**
 * Classifies an island into its visual growth tier:
 * - Tier 1: 0..2 ungrouped seats (airy center sparkle + 0..2 side crescent arcs)
 * - Tier 2: 3..7 ungrouped seats (single glowing arc ring)
 * - Tier 3: grouped seats (`signals.group` / explicit `groups`) or 8+ seats (linked constellations + escort arcs)
 *
 * @param {Record<string, unknown>[]} seats
 * @param {{ id: string, name: string }[] | undefined} explicitGroups
 * @param {string | null} hubName
 */
export function classifyInteriorTier(seats, explicitGroups, hubName) {
  /** @type {Map<string, { id: string, name: string, members: Record<string, unknown>[] }>} */
  const groupMap = new Map();
  for (const g of explicitGroups ?? []) {
    if (g.id) groupMap.set(g.id, { id: g.id, name: g.name, members: [] });
  }
  /** @type {Record<string, unknown>[]} */
  const looseSeats = [];

  for (const s of seats) {
    const g = seatGroup(s);
    if (g !== null) {
      let bucket = groupMap.get(g.id);
      if (bucket === undefined) {
        bucket = { id: g.id, name: g.name, members: [] };
        groupMap.set(g.id, bucket);
      }
      bucket.members.push(s);
    } else {
      looseSeats.push(s);
    }
  }

  const squadGroups = [...groupMap.values()].map((g) => {
    const members = [...g.members].sort((a, b) => {
      const aName = String(a["seat"] ?? "");
      const bName = String(b["seat"] ?? "");
      const aHub = aName === hubName ? 1 : 0;
      const bHub = bName === hubName ? 1 : 0;
      if (aHub !== bHub) return bHub - aHub;
      const aWork = seatVisualState(a) === "working" ? 1 : 0;
      const bWork = seatVisualState(b) === "working" ? 1 : 0;
      if (aWork !== bWork) return bWork - aWork;
      return aName.localeCompare(bName);
    });
    return { ...g, members };
  });

  /** @type {1 | 2 | 3} */
  const tier = squadGroups.length > 0 || seats.length >= 8 ? 3 : seats.length <= 2 ? 1 : 2;
  return { tier, squadGroups, looseSeats };
}

/**
 * Ensures `<defs>` holds reusable borderless radial halos (zero blur filters).
 * @param {Document} doc
 * @param {SVGElement} defs
 */
function ensureInteriorHaloDefs(doc, defs) {
  if (defs.querySelector("#c-star-busy-halo") === null) {
    const gBusy = svgEl(doc, "radialGradient", {
      id: "c-star-busy-halo",
      cx: "50%",
      cy: "50%",
      r: "50%",
    });
    gBusy.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": BUSY_ORANGE, "stop-opacity": "0.34" }),
      svgEl(doc, "stop", { offset: "58%", "stop-color": BUSY_ORANGE, "stop-opacity": "0.18" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": BUSY_ORANGE, "stop-opacity": "0" }),
    );
    defs.append(gBusy);
  }
  if (defs.querySelector("#c-star-fail-halo") === null) {
    const gFail = svgEl(doc, "radialGradient", {
      id: "c-star-fail-halo",
      cx: "50%",
      cy: "50%",
      r: "50%",
    });
    gFail.append(
      svgEl(doc, "stop", { offset: "0%", "stop-color": FAILED_RED, "stop-opacity": "0.32" }),
      svgEl(doc, "stop", { offset: "62%", "stop-color": FAILED_RED, "stop-opacity": "0.14" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": FAILED_RED, "stop-opacity": "0" }),
    );
    defs.append(gFail);
  }
}

/**
 * Appends a crisp geometric `×` cross glyph (for failed seats) with a subtle contrast halo.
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
      "stroke-width": "2.9",
      "stroke-opacity": "0.78",
      "stroke-linecap": "round",
    }),
    svgEl(doc, "path", {
      d,
      fill: "none",
      stroke,
      "stroke-width": "1.65",
      "stroke-linecap": "round",
    }),
  );
}

/**
 * Appends a crisp geometric `!` exclamation glyph (for blocked seats — vertical stem + diamond tick, zero `<circle>`).
 * @param {Document} doc
 * @param {SVGElement} parent
 * @param {number} x
 * @param {number} y
 * @param {number} halfH
 * @param {string} stroke
 */
function appendExclamationPaths(doc, parent, x, y, halfH, stroke) {
  const f = (/** @type {number} */ v) => v.toFixed(2);
  const stemD = `M ${f(x)} ${f(y - halfH)} L ${f(x)} ${f(y + halfH * 0.12)}`;
  const tickY = y + halfH * 0.82;
  const tw = Math.max(0.95, halfH * 0.34);
  const tickD = `M ${f(x)} ${f(tickY - tw)} L ${f(x + tw)} ${f(tickY)} L ${f(x)} ${f(tickY + tw)} L ${f(x - tw)} ${f(tickY)} Z`;
  parent.append(
    svgEl(doc, "path", {
      d: stemD,
      fill: "none",
      stroke: "#FFFFFF",
      "stroke-width": "2.9",
      "stroke-opacity": "0.78",
      "stroke-linecap": "round",
    }),
    svgEl(doc, "path", {
      d: stemD,
      fill: "none",
      stroke,
      "stroke-width": "1.7",
      "stroke-linecap": "round",
    }),
    svgEl(doc, "path", {
      d: tickD,
      fill: stroke,
      stroke: "#FFFFFF",
      "stroke-width": "0.7",
      "stroke-opacity": "0.85",
    }),
  );
}

/**
 * Renders one loose seat slot around the island core using distinct non-color geometry per state:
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
 * @param {{ idleWidth: number, busyWidth: number }} widths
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
      appendCrossPaths(doc, grp, mx, my, 2.8, FAILED_RED);
    } else {
      appendExclamationPaths(doc, grp, mx, my, 3.3, BLOCKED_AMBER);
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
  const strokeOpacity = isBusy ? "0.96" : isWait ? "0.46" : "0.76";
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
        d: fourPointStarD(mx, my, 2.8),
        fill: "#FFFFFF",
        stroke: BUSY_ORANGE,
        "stroke-width": "0.65",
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
 * @param {{ idleWidth: number, busyWidth: number, gapDeg: number, startOffsetRad?: number }} opts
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
      { idleWidth: opts.idleWidth, busyWidth: opts.busyWidth },
      String(s["seat"] ?? ""),
    );
  }
}

/**
 * Appends a concave 4-point star glyph (or non-color cross/exclamation shape for failed/blocked
 * seat vertices, with soft radial halo when busy/blocked/failed; zero solid circle dots).
 * @param {Document} doc
 * @param {SVGElement} parent
 * @param {number} cx
 * @param {number} cy
 * @param {number} r
 * @param {"failed" | "blocked" | "working" | "waiting" | "idle"} st
 * @param {{ depth: string }} hue
 * @param {{ isLead?: boolean, isEmblem?: boolean, reducedMotion?: boolean }} [opts]
 */
function appendStarGlyph(doc, parent, cx, cy, r, st, hue, opts = {}) {
  const isBusy = st === "working";
  const isFail = st === "failed";
  const isBlocked = st === "blocked";
  const isWait = st === "waiting";
  const scale = opts.isLead ? 1.4 : 1;
  const effR = r * scale;

  if (isBusy || isFail || isBlocked) {
    const haloR = (r >= 5.5 ? 7.5 : 6.2) * scale;
    parent.append(
      svgEl(doc, "circle", {
        cx: cx.toFixed(1),
        cy: cy.toFixed(1),
        r: haloR.toFixed(1),
        fill: isFail ? "url(#c-star-fail-halo)" : "url(#c-star-busy-halo)",
        class: opts.reducedMotion ? "c-star-halo is-static" : "c-star-halo",
      }),
    );
  }

  if (opts.isEmblem === true) {
    parent.append(
      svgEl(doc, "path", {
        d: fourPointStarD(cx, cy, effR),
        fill: "#FFFFFF",
        "fill-opacity": "0.98",
        stroke: hue.depth,
        "stroke-opacity": "0.26",
        "stroke-width": "0.55",
        class: "c-star-glyph is-emblem",
      }),
    );
    return;
  }

  if (isFail || isBlocked) {
    const grp = svgEl(doc, "g", {
      class: `c-star-glyph ${isFail ? "is-fail" : "is-blocked"}${opts.isLead ? " is-lead" : ""}`,
      "data-seat-state": st,
      "data-seat-shape": isFail ? "cross" : "exclamation",
    });
    if (isFail) {
      appendCrossPaths(doc, grp, cx, cy, Math.max(2.7, effR * 0.6), FAILED_RED);
    } else {
      appendExclamationPaths(doc, grp, cx, cy, Math.max(3.1, effR * 0.68), BLOCKED_AMBER);
    }
    parent.append(grp);
    return;
  }

  if (isBusy) {
    parent.append(
      svgEl(doc, "path", {
        d: fourPointStarD(cx, cy, effR),
        fill: BUSY_ORANGE,
        "fill-opacity": "0.98",
        class: `c-star-glyph is-busy${opts.isLead ? " is-lead" : ""}`,
        "data-seat-state": st,
        "data-seat-shape": "filled-star",
      }),
    );
    return;
  }

  // Idle / waiting seat vertices use an outlined hollow star silhouette (distinct from solid busy star in monochrome).
  parent.append(
    svgEl(doc, "path", {
      d: fourPointStarD(cx, cy, effR),
      fill: "#FFFFFF",
      "fill-opacity": isWait ? "0.20" : "0.42",
      stroke: hue.depth,
      "stroke-opacity": isWait ? "0.48" : "0.86",
      "stroke-width": isWait ? "0.9" : "1.05",
      ...(isWait ? { "stroke-dasharray": "1.5 1.2" } : {}),
      class: `c-star-glyph${isWait ? " is-wait" : " is-hollow"}${opts.isLead ? " is-lead" : ""}`,
      "data-seat-state": st,
      "data-seat-shape": isWait ? "dim-star" : "hollow-star",
    }),
  );
}

/** @param {"failed" | "blocked" | "working" | "waiting" | "idle"} st */
function stateShortEn(st) {
  return st === "working"
    ? "busy"
    : st === "blocked"
      ? "blocked"
      : st === "waiting"
        ? "wait"
        : st === "failed"
          ? "failed"
          : "idle";
}

/**
 * Renders the disjoint upper celestial zone + lower title/meta/badge + hover-revealed Jump pill
 * inside one Star Island's `contentGroup`.
 *
 * @param {{
 *   doc: Document,
 *   defs: SVGElement,
 *   contentGroup: SVGElement,
 *   isl: {
 *     line: string, displayName?: string, r: number,
 *     mode: "star" | "mesh", hubName: string | null,
 *     groups?: { id: string, name: string }[],
 *     activePairs?: ReadonlySet<string>,
 *     seats: Record<string, unknown>[],
 *     workingCount: number, waitCount: number,
 *   },
 *   hue: { fillA: string, orbit: string, hi: string, depth: string },
 *   orbitColor: string,
 *   hasFail: boolean,
 *   hasBadge: boolean,
 *   failedCount: number,
 *   blockedOnlyCount: number,
 *   reducedMotion: boolean,
 *   canEditProj: boolean,
 *   onQuickDispatchLine: (line: string, triggerEl?: Element | null) => void,
 *   onEditProject?: (line: string) => void,
 *   showTipForGroup: (title: string, sub: string) => void,
 *   hideTip: () => void,
 *   isDragging: () => boolean,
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
    reducedMotion,
    canEditProj,
  } = opts;
  ensureInteriorHaloDefs(doc, defs);

  const R = isl.r;
  const isSmall = R <= 62;
  const labelFontPx = isSmall ? 10.5 : 12;
  const { tier, squadGroups, looseSeats } = classifyInteriorTier(
    isl.seats,
    isl.groups,
    isl.hubName,
  );
  const activePairs = isl.activePairs ?? new Set();

  // Keep upper celestial graphics strictly above lower title/meta/badge bands (zero overlap)
  const maxUpperR = Math.floor(R * (hasBadge ? 0.36 : 0.43));
  const coreY = isSmall
    ? hasBadge
      ? -Math.round(R * 0.34)
      : -Math.round(R * 0.25)
    : hasBadge
      ? -Math.round(R * 0.32)
      : -Math.round(R * 0.24);
  let visualExtentR = 8;
  let relayR = Math.min(maxUpperR, Math.max(15, Math.round(R * 0.32)));

  const celGroup = svgEl(doc, "g", {
    class: `c-isl-celestial is-tier-${tier}`,
    "data-interior-tier": String(tier),
  });
  const safeId = isl.line.replace(/[^a-zA-Z0-9_-]/g, "_");

  if (tier === 1) {
    const arcR = 12;
    const halfSpanRad = ((45 / 2) * Math.PI) / 180;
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
    celGroup.append(
      svgEl(doc, "circle", {
        cx: 0,
        cy: coreY,
        r: 10,
        fill: `url(#${poolId})`,
        class: "c-nebula-veil",
      }),
    );
    appendStarGlyph(doc, celGroup, 0, coreY, 6, "idle", hue, { isEmblem: true, reducedMotion });

    const orderedT1 = sortSeatsByUrgency(isl.seats);
    if (orderedT1.length === 1) {
      const s0 = /** @type {Record<string, unknown>} */ (orderedT1[0]);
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
        { idleWidth: 2, busyWidth: 2.6 },
        String(s0["seat"] ?? ""),
      );
    } else if (orderedT1.length === 2) {
      const s0 = /** @type {Record<string, unknown>} */ (orderedT1[0]);
      const s1 = /** @type {Record<string, unknown>} */ (orderedT1[1]);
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
        { idleWidth: 2, busyWidth: 2.6 },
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
        { idleWidth: 2, busyWidth: 2.6 },
        String(s1["seat"] ?? ""),
      );
    }
    visualExtentR = 7.5;
    relayR = 16;
  } else if (tier === 2) {
    const ringR = Math.min(maxUpperR - 2, Math.max(13, Math.round(R * (hasBadge ? 0.22 : 0.25))));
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
    celGroup.append(
      svgEl(doc, "circle", {
        cx: 0,
        cy: coreY,
        r: 9.5,
        fill: `url(#${poolId})`,
        class: "c-nebula-veil",
      }),
    );
    appendStarGlyph(doc, celGroup, 0, coreY, 5.5, "idle", hue, { isEmblem: true, reducedMotion });
    appendSeatArcRing(doc, celGroup, 0, coreY, ringR, sortSeatsByUrgency(isl.seats), hue, {
      idleWidth: 2,
      busyWidth: 2.7,
      gapDeg: 14,
    });
    visualExtentR = ringR + 2;
    relayR = Math.min(maxUpperR, ringR + 4);
  } else {
    const visibleSquads = squadGroups.slice(0, 3);
    const hasSquads = visibleSquads.length > 0;
    const singleSquad = visibleSquads.length === 1;
    let outerEscortR = Math.min(maxUpperR, Math.max(24, Math.round(R * (hasBadge ? 0.31 : 0.35))));
    const orderedLoose = sortSeatsByUrgency(looseSeats);

    if (orderedLoose.length > 0) {
      if (orderedLoose.length > 8) {
        // Place urgency-sorted seats (failed ×, blocked !, working) on the wider outer ring first.
        const outerCount = Math.ceil(orderedLoose.length / 2);
        const rInner = Math.max(
          21,
          Math.min(maxUpperR - 6, Math.round(R * (hasBadge ? 0.27 : 0.3))),
        );
        const rOuter = Math.min(maxUpperR, rInner + 6);
        appendSeatArcRing(doc, celGroup, 0, coreY, rOuter, orderedLoose.slice(0, outerCount), hue, {
          idleWidth: 1.85,
          busyWidth: 2.5,
          gapDeg: 15,
        });
        appendSeatArcRing(doc, celGroup, 0, coreY, rInner, orderedLoose.slice(outerCount), hue, {
          idleWidth: 1.85,
          busyWidth: 2.5,
          gapDeg: 15,
          startOffsetRad: -Math.PI / 2 + Math.PI / Math.max(1, orderedLoose.length - outerCount),
        });
        outerEscortR = rOuter;
      } else {
        const escortR = hasSquads
          ? Math.min(maxUpperR, Math.max(24, Math.round(R * (hasBadge ? 0.31 : 0.34))))
          : Math.min(maxUpperR, Math.max(20, Math.round(R * 0.3)));
        appendSeatArcRing(doc, celGroup, 0, coreY, escortR, orderedLoose, hue, {
          idleWidth: 2,
          busyWidth: 2.65,
          gapDeg: 14,
        });
        outerEscortR = escortR;
      }
      visualExtentR = Math.max(visualExtentR, outerEscortR + 2);
    }

    if (!hasSquads) {
      appendStarGlyph(doc, celGroup, 0, coreY, 6.2, "idle", hue, { isEmblem: true, reducedMotion });
    } else {
      const sqCount = visibleSquads.length;
      const innerClearR =
        looseSeats.length > 0
          ? Math.max(16, outerEscortR - (looseSeats.length > 8 ? 10 : 5))
          : maxUpperR - 2;
      const nebulaR = singleSquad
        ? Math.min(21, Math.max(isSmall ? 12 : 16, Math.min(Math.round(R * 0.21), innerClearR)))
        : sqCount === 2
          ? Math.min(16, Math.max(10.5, Math.floor((innerClearR - 2) / 1.92)))
          : Math.min(13, Math.max(9, Math.floor((innerClearR - 2) / 2.72)));
      const horizStep = singleSquad ? 0 : nebulaR * (sqCount === 2 ? 1.84 : 1.72);

      const veilId = `c-nebula-veil-${safeId}`;
      if (defs.querySelector(`#${veilId}`) === null) {
        const ng = svgEl(doc, "radialGradient", { id: veilId, cx: "50%", cy: "50%", r: "50%" });
        ng.append(
          svgEl(doc, "stop", { offset: "0%", "stop-color": hue.depth, "stop-opacity": "0.42" }),
          svgEl(doc, "stop", { offset: "72%", "stop-color": hue.depth, "stop-opacity": "0.22" }),
          svgEl(doc, "stop", { offset: "100%", "stop-color": hue.depth, "stop-opacity": "0" }),
        );
        defs.append(ng);
      }

      visibleSquads.forEach((sq, sqIdx) => {
        const offsetIdx = sqIdx - (sqCount - 1) / 2;
        const scx = offsetIdx * horizStep;
        const scy = coreY + (sqCount > 1 ? (sqIdx % 2 === 0 ? -2 : 2) : 0);
        const coreMembers = sq.members.slice(0, MAX_LINKED_STARS);
        const companionMembers = sq.members.slice(MAX_LINKED_STARS);
        const tpl = getConstellationTemplate(Math.max(1, coreMembers.length), isl.mode);
        const sqGroup = svgEl(doc, "g", {
          class: "c-const-group",
          "data-const-squad": sq.id,
          "data-const-name": tpl.name,
        });
        sqGroup.append(
          svgEl(doc, "circle", {
            cx: scx.toFixed(1),
            cy: scy.toFixed(1),
            r: (nebulaR + 3).toFixed(1),
            fill: `url(#${veilId})`,
            class: "c-nebula-veil",
          }),
          svgEl(doc, "circle", {
            cx: scx.toFixed(1),
            cy: scy.toFixed(1),
            r: nebulaR.toFixed(1),
            fill: "#FFFFFF",
            "fill-opacity": "0.30",
            class: "c-const-nebula",
          }),
        );

        const spread = nebulaR * 0.72;
        const starCoords = coreMembers.map((m, mi) => {
          const pt = tpl.pts[mi] ?? [0, 0];
          return {
            x: scx + pt[0] * spread,
            y: scy + pt[1] * spread,
            seat: m,
            name: String(m["seat"] ?? ""),
            st: seatVisualState(m),
          };
        });

        let activeSilkCount = 0;
        for (const [ai, bi] of tpl.edges) {
          const a = starCoords[ai];
          const b = starCoords[bi];
          if (a === undefined || b === undefined) continue;
          const isLiveSilk = activePairs.has(pairKey(a.name, b.name));
          if (isLiveSilk) activeSilkCount += 1;
          sqGroup.append(
            svgEl(doc, "line", {
              x1: a.x.toFixed(1),
              y1: a.y.toFixed(1),
              x2: b.x.toFixed(1),
              y2: b.y.toFixed(1),
              stroke: "#FFFFFF",
              "stroke-width": isLiveSilk ? "1.8" : "1.2",
              "stroke-opacity": isLiveSilk ? "0.96" : "0.64",
              "stroke-linecap": "round",
              class: `c-const-silk${isLiveSilk ? " is-live" : ""}`,
            }),
          );
          if (isLiveSilk && !reducedMotion) {
            sqGroup.append(
              svgEl(doc, "line", {
                x1: a.x.toFixed(1),
                y1: a.y.toFixed(1),
                x2: b.x.toFixed(1),
                y2: b.y.toFixed(1),
                stroke: "#FFFFFF",
                "stroke-width": "2.1",
                "stroke-linecap": "round",
                class: "c-const-silk-pulse",
              }),
            );
          }
        }

        if (starCoords.length === 0) {
          appendStarGlyph(doc, sqGroup, scx, scy, 4, "waiting", hue, { reducedMotion });
        } else {
          starCoords.forEach((sc, si) => {
            const isLead = si === 0 && starCoords.length >= 2;
            const baseR = sc.st === "working" ? 5.8 : sc.st === "failed" ? 5 : 4;
            appendStarGlyph(doc, sqGroup, sc.x, sc.y, baseR, sc.st, hue, {
              isLead,
              reducedMotion,
            });
          });
        }

        companionMembers.forEach((cm, ci) => {
          const ang =
            -Math.PI * 0.35 + (ci / Math.max(1, companionMembers.length)) * Math.PI * 1.45;
          const cr = nebulaR + 4;
          const cst = seatVisualState(cm);
          appendStarGlyph(
            doc,
            sqGroup,
            scx + Math.cos(ang) * cr,
            scy + Math.sin(ang) * cr,
            cst === "working" ? 4 : 2.5,
            cst,
            hue,
            { reducedMotion },
          );
        });

        const rawSqName = sq.name.trim();
        const isGeneric = rawSqName === "" || /^unnamed(\s+\d+)?$/i.test(rawSqName);
        const tipTitle = `${isGeneric ? tpl.name : `${rawSqName} · ${tpl.name}`} (${sq.members.length})`;
        const memberTags = sq.members
          .slice(0, 8)
          .map((m, mi) => {
            const mName = String(m["seat"] ?? "");
            const lbl = seatTitle(m, mName) ?? `@${mName}`;
            return `${mi === 0 && sq.members.length >= 2 ? "α " : ""}${lbl} (${stateShortEn(seatVisualState(m))})`;
          })
          .join(" · ");
        const tipSub =
          sq.members.length === 0
            ? "Empty group"
            : `${memberTags}${sq.members.length > 8 ? ` +${sq.members.length - 8}` : ""}${activeSilkCount > 0 ? ` · ${activeSilkCount} active links` : ""}`;

        sqGroup.addEventListener("mouseenter", (e) => {
          if (opts.isDragging()) return;
          e.stopPropagation();
          opts.showTipForGroup(tipTitle, tipSub);
        });
        sqGroup.addEventListener("mouseleave", () => {
          opts.hideTip();
        });

        celGroup.append(sqGroup);
        visualExtentR = Math.max(visualExtentR, nebulaR + 3);
      });
    }
    relayR = Math.min(maxUpperR, Math.max(visualExtentR + 2, outerEscortR));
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

  // Disjoint Lower Bands: guaranteed whitespace below upper celestial graphics
  const badgeH = hasBadge ? (isSmall ? 14 : 15) : 0;
  const btnH = isSmall ? 15 : 16;
  const upperBottomY = coreY + visualExtentR;
  const minNameY = Math.ceil(upperBottomY + (hasBadge ? 12 : 16) + labelFontPx * 0.72);
  const reserveBelowName = 13 + (hasBadge ? badgeH + 6 : 0) + btnH + 8;
  const maxSafeNameY = Math.round(R - reserveBelowName);
  const nameY = Math.max(
    Math.ceil(upperBottomY + 10),
    Math.min(maxSafeNameY, Math.max(Math.round(R * 0.24), minNameY)),
  );
  const metaY = nameY + (isSmall ? 12 : 13.5);
  const badgeY = metaY + 4;
  const btnY = hasBadge ? badgeY + badgeH + 4 : metaY + (isSmall ? 5 : 6);

  const displayLabel = isl.displayName && isl.displayName !== "" ? isl.displayName : isl.line;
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
  if (squadGroups.length > 0) {
    metaBits.push(`${squadGroups.length} ${squadGroups.length === 1 ? "group" : "groups"}`);
  }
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
    const bt = svgEl(doc, "text", { x: 0, y: badgeY + badgeH - 4, "text-anchor": "middle" });
    bt.textContent = badgeText;
    bg.append(bt);
    contentGroup.append(bg);
  }

  // Hover/selection-revealed quick actions capsule (hidden at rest)
  const actionsGroup = svgEl(doc, "g", { class: "c-isl-actions" });
  const qx = canEditProj ? -32 : -21;
  const qBtn = svgEl(doc, "g", { class: "c-isl-quick cc-quick-btn" });
  qBtn.append(svgEl(doc, "rect", { x: qx, y: btnY, width: 42, height: btnH, rx: btnH / 2 }));
  const qt = svgEl(doc, "text", { x: qx + 21, y: btnY + btnH - 4.8, "text-anchor": "middle" });
  qt.textContent = "Jump";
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
  actionsGroup.append(qBtn);

  if (canEditProj) {
    const eBtn = svgEl(doc, "g", { class: "c-isl-quick c-isl-edit" });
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
    innerRelay,
    innerHi,
    innerSat,
  };
}
