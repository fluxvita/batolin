// Pure-DOM flat Shape Critters avatar engine for batolin ui (GrokBot-style peeking framing).
// Pure createElementNS SVG construction and session-memory overrides only (100% CSP safe).
// Every role locks its organic flat silhouette; users may customize skin color, headwear, and
// eyewear through the lightweight porcelain popover.

import { t as say } from "./words-board.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const INK = "#111318";
const WHITE = "#ffffff";
const CRIMSON = "#dc2626";
const OFFLINE_FILL = "#d8d5cc";

/** @typedef {{ id: string, name: string, hex: string, rim?: string }} AvatarSkin */
/** @typedef {{ id: string, name: string }} AvatarOption */
/** @typedef {{ skin?: string, hat?: string, eyewear?: string }} AvatarOverride */
/**
 * @typedef {{
 *   roleId: string,
 *   roleZh: string,
 *   shape: string,
 *   shapeName: string,
 *   eyes: string,
 *   badge: string,
 *   skin: string,
 *   hat: string,
 *   eyewear: string,
 *   isCustomized: boolean,
 * }} SeatAvatarConfig
 */

/** @type {readonly AvatarSkin[]} */
export const AVATAR_SKINS = [
  {
    id: "apricot",
    get name() {
      return say("avatar.skinApricot");
    },
    hex: "#FFE08A",
  },
  {
    id: "coral",
    get name() {
      return say("avatar.skinCoral");
    },
    hex: "#FF8566",
  },
  {
    id: "mint",
    get name() {
      return say("avatar.skinMint");
    },
    hex: "#74D680",
  },
  {
    id: "sky",
    get name() {
      return say("avatar.skinSky");
    },
    hex: "#6EC6F8",
  },
  {
    id: "berry",
    get name() {
      return say("avatar.skinBerry");
    },
    hex: "#FF7B93",
  },
  {
    id: "lilac",
    get name() {
      return say("avatar.skinLilac");
    },
    hex: "#B49BFF",
  },
  {
    id: "aqua",
    get name() {
      return say("avatar.skinAqua");
    },
    hex: "#5CD6C8",
  },
  {
    id: "lemon",
    get name() {
      return say("avatar.skinLemon");
    },
    hex: "#FFD95A",
  },
  {
    id: "peach",
    get name() {
      return say("avatar.skinPeach");
    },
    hex: "#FFA88C",
  },
  {
    id: "porcelain",
    get name() {
      return say("avatar.skinPorcelain");
    },
    hex: "#FFFFFF",
    rim: "#DDD9CE",
  },
];

/** @type {Record<string, AvatarSkin>} */
const SKIN_BY_ID = Object.fromEntries(AVATAR_SKINS.map((s) => [s.id, s]));

/** @type {readonly AvatarOption[]} */
export const AVATAR_HATS = [
  {
    id: "none",
    get name() {
      return say("avatar.none");
    },
  },
  {
    id: "captain",
    get name() {
      return say("avatar.hatCaptain");
    },
  },
  {
    id: "hardhat",
    get name() {
      return say("avatar.hatHardhat");
    },
  },
  {
    id: "headphones",
    get name() {
      return say("avatar.hatHeadphones");
    },
  },
  {
    id: "postman",
    get name() {
      return say("avatar.hatPostman");
    },
  },
  {
    id: "books",
    get name() {
      return say("avatar.hatBooks");
    },
  },
  {
    id: "windup",
    get name() {
      return say("avatar.hatWindup");
    },
  },
];

/** @type {readonly AvatarOption[]} */
export const AVATAR_EYEWEAR = [
  {
    id: "none",
    get name() {
      return say("avatar.none");
    },
  },
  {
    id: "magnifier",
    get name() {
      return say("avatar.eyeMagnifier");
    },
  },
  {
    id: "square-glasses",
    get name() {
      return say("avatar.eyeSquare");
    },
  },
  {
    id: "round-glasses",
    get name() {
      return say("avatar.eyeRound");
    },
  },
  {
    id: "sunglasses",
    get name() {
      return say("avatar.eyeShades");
    },
  },
];

/**
 * @typedef {{
 *   name: string,
 *   top: { x: number, y: number, rot: number },
 *   eyes: { x: number, y: number },
 *   sides: { lx: number, rx: number, y: number },
 *   badge: { x: number, y: number },
 *   draw: (doc: Document, fill: string, rim?: string) => SVGElement,
 * }} ShapeDef
 */

/**
 * Helper to create an SVG element cleanly.
 * @param {Document} doc
 * @param {string} tag
 * @param {Record<string, string | number | undefined>} [attrs]
 * @param {(SVGElement | null | undefined)[]} [children]
 */
function svgEl(doc, tag, attrs = {}, children = []) {
  const n = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined) n.setAttribute(k, String(v));
  }
  for (const c of children) if (c) n.append(c);
  return n;
}

/**
 * Eight pure matte-flat silhouettes calibrated to peek ~68%-75% above the y=77 bottom crop line.
 * @type {Record<string, ShapeDef>}
 */
const SHAPES = {
  circle: {
    get name() {
      return say("avatar.shapeOrb");
    },
    top: { x: 46, y: 31, rot: -11 },
    eyes: { x: 50, y: 56 },
    sides: { lx: 21, rx: 79, y: 57 },
    badge: { x: 70, y: 69 },
    draw(doc, fill, rim) {
      return svgEl(doc, "circle", {
        cx: 50,
        cy: 61,
        r: 29.5,
        fill,
        stroke: rim ?? "none",
        "stroke-width": rim ? 1.6 : 0,
      });
    },
  },
  bean: {
    get name() {
      return say("avatar.shapeBean");
    },
    top: { x: 56, y: 27, rot: 7 },
    eyes: { x: 53, y: 52 },
    sides: { lx: 31, rx: 78, y: 55 },
    badge: { x: 67, y: 69 },
    draw(doc, fill, rim) {
      return svgEl(doc, "path", {
        d: "M 55 26 C 73 26 82 42 78 61 C 74 81 57 92 41 91 C 28 90 23 78 29 66 C 33 58 32 52 32 44 C 33 32 42 26 55 26 Z",
        fill,
        stroke: rim ?? "none",
        "stroke-width": rim ? 1.6 : 0,
      });
    },
  },
  pillow: {
    get name() {
      return say("avatar.shapeSquircle");
    },
    top: { x: 50, y: 38, rot: 0 },
    eyes: { x: 50, y: 58 },
    sides: { lx: 22, rx: 78, y: 58 },
    badge: { x: 70, y: 69 },
    draw(doc, fill, rim) {
      return svgEl(doc, "path", {
        d: "M 27 33 C 37 36 43 38 50 38 C 57 38 63 36 73 33 C 82 30 86 37 81 46 C 78 53 78 64 81 72 C 86 82 81 90 72 86 C 63 83 57 82 50 82 C 43 82 37 83 28 86 C 19 90 14 82 19 72 C 22 64 22 53 19 46 C 14 37 18 30 27 33 Z",
        fill,
        stroke: rim ?? "none",
        "stroke-width": rim ? 1.6 : 0,
      });
    },
  },
  oval: {
    get name() {
      return say("avatar.shapeMochi");
    },
    top: { x: 50, y: 36, rot: 0 },
    eyes: { x: 50, y: 60 },
    sides: { lx: 18, rx: 82, y: 60 },
    badge: { x: 72, y: 70 },
    draw(doc, fill, rim) {
      return svgEl(doc, "path", {
        d: "M 50 36 C 73 36 84 48 84 63 C 84 79 72 88 50 88 C 28 88 16 79 16 63 C 16 48 27 36 50 36 Z",
        fill,
        stroke: rim ?? "none",
        "stroke-width": rim ? 1.6 : 0,
      });
    },
  },
  onigiri: {
    get name() {
      return say("avatar.shapeOnigiri");
    },
    top: { x: 50, y: 28, rot: 0 },
    eyes: { x: 50, y: 55 },
    sides: { lx: 24, rx: 76, y: 58 },
    badge: { x: 68, y: 69 },
    draw(doc, fill, rim) {
      return svgEl(doc, "path", {
        d: "M 50 28 C 62 28 68 39 76 53 C 83 66 89 74 84 83 C 80 90 67 90 50 90 C 33 90 20 90 16 83 C 11 74 17 66 24 53 C 32 39 38 28 50 28 Z",
        fill,
        stroke: rim ?? "none",
        "stroke-width": rim ? 1.6 : 0,
      });
    },
  },
  cloud: {
    get name() {
      return say("avatar.shapeCloud");
    },
    top: { x: 61, y: 39, rot: 14 },
    eyes: { x: 48, y: 59 },
    sides: { lx: 19, rx: 81, y: 60 },
    badge: { x: 25, y: 38 },
    draw(doc, fill, rim) {
      const g = svgEl(doc, "g");
      if (rim) {
        g.append(
          svgEl(doc, "circle", { cx: 48, cy: 61, r: 22.3, fill: rim }),
          svgEl(doc, "circle", { cx: 36, cy: 50, r: 16.3, fill: rim }),
          svgEl(doc, "circle", { cx: 59, cy: 48, r: 16.3, fill: rim }),
          svgEl(doc, "circle", { cx: 23, cy: 64, r: 15.3, fill: rim }),
          svgEl(doc, "circle", { cx: 74, cy: 65, r: 15.8, fill: rim }),
          svgEl(doc, "circle", { cx: 39, cy: 75, r: 14.8, fill: rim }),
          svgEl(doc, "circle", { cx: 60, cy: 75, r: 14.3, fill: rim }),
        );
      }
      g.append(
        svgEl(doc, "circle", { cx: 48, cy: 61, r: 21, fill }),
        svgEl(doc, "circle", { cx: 36, cy: 50, r: 15, fill }),
        svgEl(doc, "circle", { cx: 59, cy: 48, r: 15, fill }),
        svgEl(doc, "circle", { cx: 23, cy: 64, r: 14, fill }),
        svgEl(doc, "circle", { cx: 74, cy: 65, r: 14.5, fill }),
        svgEl(doc, "circle", { cx: 39, cy: 75, r: 13.5, fill }),
        svgEl(doc, "circle", { cx: 60, cy: 75, r: 13, fill }),
      );
      return g;
    },
  },
  gourd: {
    get name() {
      return say("avatar.shapePudding");
    },
    top: { x: 50, y: 37, rot: 0 },
    eyes: { x: 50, y: 58 },
    sides: { lx: 23, rx: 77, y: 58 },
    badge: { x: 70, y: 69 },
    draw(doc, fill, rim) {
      return svgEl(doc, "path", {
        d: "M 50 37 C 66 37 73 46 76 58 C 78 65 86 71 84 80 C 82 89 71 91 61 86 C 55 83 45 83 39 86 C 29 91 18 89 16 80 C 14 71 22 65 24 58 C 27 46 34 37 50 37 Z",
        fill,
        stroke: rim ?? "none",
        "stroke-width": rim ? 1.6 : 0,
      });
    },
  },
  pear: {
    get name() {
      return say("avatar.shapeDrop");
    },
    top: { x: 50, y: 34, rot: 0 },
    eyes: { x: 50, y: 61 },
    sides: { lx: 24, rx: 76, y: 63 },
    badge: { x: 69, y: 70 },
    draw(doc, fill, rim) {
      return svgEl(doc, "path", {
        d: "M 50 34 C 62 34 66 44 72 55 C 79 67 82 76 76 84 C 70 91 60 91 50 91 C 40 91 30 91 24 84 C 18 76 21 67 28 55 C 34 44 38 34 50 34 Z",
        fill,
        stroke: rim ?? "none",
        "stroke-width": rim ? 1.6 : 0,
      });
    },
  },
};

/** The shape of that name; the round one for a name there is none of. @param {string} name */
const shapeOf = (name) => SHAPES[name] ?? /** @type {ShapeDef} */ (SHAPES["circle"]);

/**
 * Role presets: each role locks its silhouette, expression, and role badge while exposing
 * skin, hat, and eyewear as lightweight customizable slots.
 */
export const ROLE_PRESETS = {
  hub: {
    roleId: "hub",
    get roleZh() {
      return say("avatar.roleHub");
    },
    shape: "circle",
    eyes: "glancing",
    badge: "none",
    skin: "apricot",
    hat: "captain",
    eyewear: "none",
  },
  research: {
    roleId: "research",
    get roleZh() {
      return say("avatar.roleResearch");
    },
    shape: "bean",
    eyes: "wink-peek",
    badge: "none",
    skin: "coral",
    hat: "none",
    eyewear: "magnifier",
  },
  testing: {
    roleId: "testing",
    get roleZh() {
      return say("avatar.roleQa");
    },
    shape: "pillow",
    eyes: "lookup",
    badge: "none",
    skin: "mint",
    hat: "hardhat",
    eyewear: "none",
  },
  coding: {
    roleId: "coding",
    get roleZh() {
      return say("avatar.roleDev");
    },
    shape: "oval",
    eyes: "coder",
    badge: "none",
    skin: "sky",
    hat: "headphones",
    eyewear: "square-glasses",
  },
  security: {
    roleId: "security",
    get roleZh() {
      return say("avatar.roleSecurity");
    },
    shape: "onigiri",
    eyes: "glancing",
    badge: "shield",
    skin: "berry",
    hat: "none",
    eyewear: "sunglasses",
  },
  inbox: {
    roleId: "inbox",
    get roleZh() {
      return say("avatar.roleInbox");
    },
    shape: "cloud",
    eyes: "happy-arc",
    badge: "envelope",
    skin: "lilac",
    hat: "postman",
    eyewear: "none",
  },
  memory: {
    roleId: "memory",
    get roleZh() {
      return say("avatar.roleMemory");
    },
    shape: "gourd",
    eyes: "glancing",
    badge: "none",
    skin: "aqua",
    hat: "books",
    eyewear: "round-glasses",
  },
  cron: {
    roleId: "cron",
    get roleZh() {
      return say("avatar.roleCron");
    },
    shape: "pear",
    eyes: "star",
    badge: "none",
    skin: "lemon",
    hat: "windup",
    eyewear: "none",
  },
};

/** @type {(keyof typeof ROLE_PRESETS)[]} */
const NON_HUB_ROLES = ["coding", "research", "testing", "security", "inbox", "memory", "cron"];

/** @type {readonly [keyof typeof ROLE_PRESETS, RegExp][]} */
const ROLE_PATTERNS = [
  ["hub", /(?:^|[\s_\-:@/])(hub|lead|coord|orchestr|chief|captain)(?:$|[\s_\-:/])|总控|调度|指挥/i],
  [
    "research",
    /(?:^|[\s_\-:@/])(research|scout|explore|invest|analy|probe|rfc)(?:$|[\s_\-:/])|调研|研究|探索|分析/i,
  ],
  [
    "testing",
    /(?:^|[\s_\-:@/])(test|qa|verify|spec|lint|e2e|check|debug)(?:$|[\s_\-:/])|测试|质检|验收|回归/i,
  ],
  [
    "security",
    /(?:^|[\s_\-:@/])(sec|guard|review|perm|auth|safe|audit|gate)(?:$|[\s_\-:/])|安全|审查|风控|权限|合规/i,
  ],
  [
    "inbox",
    /(?:^|[\s_\-:@/])(inbox|triage|mail|msg|ops|support|notify|dispatch)(?:$|[\s_\-:/])|收件|分拣|消息|运维|值班/i,
  ],
  [
    "memory",
    /(?:^|[\s_\-:@/])(mem|doc|wiki|note|brief|arch|plan|summary|write)(?:$|[\s_\-:/])|记忆|文档|档案|简报|总结|规划/i,
  ],
  [
    "cron",
    /(?:^|[\s_\-:@/])(cron|watch|sched|poll|timer|sync|monitor|heartbeat)(?:$|[\s_\-:/])|定时|巡检|监控|同步/i,
  ],
  [
    "coding",
    /(?:^|[\s_\-:@/])(code|coder|dev|feat|fix|impl|eng|front|back|ui|api|build|worker)(?:$|[\s_\-:/])|开发|编码|前端|后端|实现|修/i,
  ],
];

/**
 * Deterministic FNV-1a 32-bit hash for stable role assignment when no keyword matches.
 * @param {string} str
 */
function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Resolves the locked role preset for a seat from its hub flag, seat id, and optional title.
 * @param {string} seatName
 * @param {string | null | undefined} [title]
 * @param {boolean} [isHub]
 * @returns {keyof typeof ROLE_PRESETS}
 */
export function resolveSeatRole(seatName, title, isHub = false) {
  if (isHub) return "hub";
  const hay = `${seatName} ${title ?? ""}`;
  for (const [roleId, re] of ROLE_PATTERNS) {
    if (re.test(hay)) return roleId;
  }
  return NON_HUB_ROLES[hashString(seatName || "seat") % NON_HUB_ROLES.length] ?? "coding";
}

// --- In-memory session overrides (strictly ephemeral, honoring UI privacy boundary) ---------

/** @type {Map<string, AvatarOverride>} */
const overrides = new Map();
/** @type {Set<() => void>} */
const listeners = new Set();
let avatarRev = 0;
let clipSeq = 0;

function notifyAvatarChange() {
  avatarRev++;
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      // Listener errors must not break avatar customization.
    }
  }
}

/** Monotonic counter included in canvas render signatures so edits repaint immediately. */
export function getAvatarRevision() {
  return avatarRev;
}

/**
 * Subscribe to avatar customization updates. Returns an unsubscribe function.
 * @param {() => void} fn
 */
export function subscribeAvatarChanges(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Canonical key for a seat's avatar override (scoped by line when present).
 * @param {string | null | undefined} line
 * @param {string} seat
 */
export function seatAvatarKey(line, seat) {
  return line ? `${line}:${seat}` : seat;
}

/**
 * Returns the resolved 3-slot customizable avatar config for a seat (shape stays locked by role).
 * @param {string} seatName
 * @param {{ line?: string | null, title?: string | null, isHub?: boolean }} [opts]
 * @returns {SeatAvatarConfig}
 */
export function getSeatAvatar(seatName, opts = {}) {
  const roleId = resolveSeatRole(seatName, opts.title, opts.isHub === true);
  const base = ROLE_PRESETS[roleId];
  const key = seatAvatarKey(opts.line, seatName);
  const ov = overrides.get(key) ?? overrides.get(seatName);
  const skin = ov?.skin && SKIN_BY_ID[ov.skin] ? ov.skin : base.skin;
  const hat = ov?.hat && AVATAR_HATS.some((h) => h.id === ov.hat) ? ov.hat : base.hat;
  const eyewear =
    ov?.eyewear && AVATAR_EYEWEAR.some((e) => e.id === ov.eyewear) ? ov.eyewear : base.eyewear;
  const shapeDef = shapeOf(base.shape);
  return {
    roleId: base.roleId,
    roleZh: base.roleZh,
    shape: base.shape,
    shapeName: shapeDef.name,
    eyes: base.eyes,
    badge: base.badge,
    skin,
    hat,
    eyewear,
    isCustomized: skin !== base.skin || hat !== base.hat || eyewear !== base.eyewear,
  };
}

/**
 * Updates only the 3 allowed cosmetic slots (`skin`, `hat`, `eyewear`) for a seat.
 * @param {string | null | undefined} line
 * @param {string} seatName
 * @param {AvatarOverride} patch
 */
export function setSeatAvatarOverride(line, seatName, patch) {
  const key = seatAvatarKey(line, seatName);
  const prev = overrides.get(key) ?? {};
  const next = { ...prev };
  if (patch.skin !== undefined && SKIN_BY_ID[patch.skin]) next.skin = patch.skin;
  if (patch.hat !== undefined && AVATAR_HATS.some((h) => h.id === patch.hat)) next.hat = patch.hat;
  if (patch.eyewear !== undefined && AVATAR_EYEWEAR.some((e) => e.id === patch.eyewear)) {
    next.eyewear = patch.eyewear;
  }
  overrides.set(key, next);
  notifyAvatarChange();
}

/**
 * Resets a seat's cosmetic overrides back to its role defaults.
 * @param {string | null | undefined} line
 * @param {string} seatName
 */
export function resetSeatAvatarOverride(line, seatName) {
  const key = seatAvatarKey(line, seatName);
  if (overrides.delete(key) || overrides.delete(seatName)) {
    notifyAvatarChange();
  }
}

// --- Pure SVG part builders ------------------------------------------------------------------

/**
 * @param {Document} doc
 * @param {string} eyeStyle
 * @param {string} state
 * @param {{ x: number, y: number }} anchor
 * @param {boolean} hasSunglasses
 */
function buildEyes(doc, eyeStyle, state, anchor, hasSunglasses) {
  if (hasSunglasses && state !== "blocked" && state !== "failed" && state !== "offline") {
    return svgEl(doc, "g");
  }
  const g = svgEl(doc, "g", { transform: `translate(${anchor.x} ${anchor.y})` });

  if (state === "offline") {
    g.append(
      svgEl(doc, "path", {
        d: "M -15 0 Q -10 3 -5 0",
        fill: "none",
        stroke: "#5c606a",
        "stroke-width": 2.9,
        "stroke-linecap": "round",
      }),
      svgEl(doc, "path", {
        d: "M 5 0 Q 10 3 15 0",
        fill: "none",
        stroke: "#5c606a",
        "stroke-width": 2.9,
        "stroke-linecap": "round",
      }),
    );
    return g;
  }

  if (state === "failed") {
    g.append(
      svgEl(doc, "circle", { cx: -10.5, cy: 0, r: 7.4, fill: WHITE }),
      svgEl(doc, "circle", { cx: 10.5, cy: 0, r: 7.4, fill: WHITE }),
      svgEl(doc, "path", {
        d: "M -13.5 -3 L -7.5 3 M -7.5 -3 L -13.5 3",
        stroke: CRIMSON,
        "stroke-width": 2.7,
        "stroke-linecap": "round",
      }),
      svgEl(doc, "path", {
        d: "M 7.5 -3 L 13.5 3 M 13.5 -3 L 7.5 3",
        stroke: CRIMSON,
        "stroke-width": 2.7,
        "stroke-linecap": "round",
      }),
    );
    return g;
  }

  if (state === "blocked") {
    const by = hasSunglasses ? -3.4 : 0;
    g.append(
      svgEl(doc, "circle", { cx: -10.5, cy: by, r: 7.6, fill: WHITE }),
      svgEl(doc, "circle", { cx: 10.5, cy: by, r: 7.6, fill: WHITE }),
      svgEl(doc, "circle", { cx: -13.6, cy: by + 0.3, r: 3.6, fill: INK }),
      svgEl(doc, "circle", { cx: 7.4, cy: by + 0.3, r: 3.6, fill: INK }),
    );
    return g;
  }

  const scanCls = state === "working" ? "cr-pupil-scan" : undefined;

  switch (eyeStyle) {
    case "glancing": {
      g.append(
        svgEl(doc, "circle", { cx: -10.5, cy: 0, r: 7.2, fill: WHITE }),
        svgEl(doc, "circle", { cx: 10.5, cy: 0, r: 7.2, fill: WHITE }),
        svgEl(doc, "g", { class: scanCls }, [
          svgEl(doc, "circle", { cx: -8.3, cy: -0.6, r: 3.5, fill: INK }),
          svgEl(doc, "circle", { cx: 12.7, cy: -0.6, r: 3.5, fill: INK }),
        ]),
      );
      break;
    }
    case "lookup": {
      g.append(
        svgEl(doc, "circle", { cx: -10.2, cy: 0, r: 7.4, fill: WHITE }),
        svgEl(doc, "circle", { cx: 10.2, cy: 0, r: 7.4, fill: WHITE }),
        svgEl(doc, "g", { class: scanCls }, [
          svgEl(doc, "circle", { cx: -9.6, cy: -3.2, r: 3.5, fill: INK }),
          svgEl(doc, "circle", { cx: 10.8, cy: -3.2, r: 3.5, fill: INK }),
        ]),
      );
      break;
    }
    case "coder": {
      const lidId = `cr-lid-${++clipSeq}`;
      g.append(
        svgEl(doc, "defs", {}, [
          svgEl(doc, "clipPath", { id: lidId }, [
            svgEl(doc, "rect", { x: -24, y: -1.4, width: 48, height: 14 }),
          ]),
        ]),
        svgEl(doc, "g", { "clip-path": `url(#${lidId})` }, [
          svgEl(doc, "circle", { cx: -12.5, cy: 0.8, r: 7.2, fill: WHITE }),
          svgEl(doc, "circle", { cx: 12.5, cy: 0.8, r: 7.2, fill: WHITE }),
          svgEl(doc, "g", { class: scanCls }, [
            svgEl(doc, "circle", { cx: -12.2, cy: 1.2, r: 3.5, fill: INK }),
            svgEl(doc, "circle", { cx: 12.8, cy: 1.2, r: 3.5, fill: INK }),
          ]),
        ]),
        svgEl(doc, "line", {
          x1: -19.5,
          y1: -1.4,
          x2: -5.5,
          y2: -1.4,
          stroke: INK,
          "stroke-width": 2.3,
          "stroke-linecap": "round",
        }),
        svgEl(doc, "line", {
          x1: 5.5,
          y1: -1.4,
          x2: 19.5,
          y2: -1.4,
          stroke: INK,
          "stroke-width": 2.3,
          "stroke-linecap": "round",
        }),
      );
      break;
    }
    case "wink-peek": {
      g.append(
        svgEl(doc, "circle", { cx: -11.5, cy: 0, r: 8.8, fill: WHITE }),
        svgEl(doc, "g", { class: scanCls }, [
          svgEl(doc, "circle", { cx: -9.8, cy: 0.2, r: 4.3, fill: INK }),
          svgEl(doc, "circle", { cx: -8.1, cy: -1.6, r: 1.4, fill: WHITE }),
        ]),
        svgEl(doc, "path", {
          d: "M 14.5 -3.6 L 7.8 0.2 L 14.5 3.6",
          fill: "none",
          stroke: INK,
          "stroke-width": 2.8,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      );
      break;
    }
    case "happy-arc": {
      g.append(
        svgEl(doc, "path", {
          d: "M -15.5 1.8 A 5.2 5.2 0 0 1 -5.2 1.8",
          fill: "none",
          stroke: INK,
          "stroke-width": 3,
          "stroke-linecap": "round",
        }),
        svgEl(doc, "path", {
          d: "M 5.2 1.8 A 5.2 5.2 0 0 1 15.5 1.8",
          fill: "none",
          stroke: INK,
          "stroke-width": 3,
          "stroke-linecap": "round",
        }),
      );
      break;
    }
    case "star": {
      const inner = svgEl(doc, "g", { class: scanCls });
      for (const cx of [-11.2, 11.2]) {
        inner.append(
          svgEl(doc, "circle", { cx, cy: 0, r: 7.4, fill: WHITE }),
          svgEl(doc, "path", {
            d: `M ${cx} -6.8 Q ${cx + 1.1} -1.1 ${cx + 6.8} 0 Q ${cx + 1.1} 1.1 ${cx} 6.8 Q ${cx - 1.1} 1.1 ${cx - 6.8} 0 Q ${cx - 1.1} -1.1 ${cx} -6.8 Z`,
            fill: INK,
          }),
        );
      }
      g.append(inner);
      break;
    }
  }
  return g;
}

/**
 * @param {Document} doc
 * @param {string} id
 * @param {{ x: number, y: number }} anchor
 * @param {string} state
 */
function buildEyewear(doc, id, anchor, state) {
  if (id === "none") return svgEl(doc, "g");
  const g = svgEl(doc, "g", { transform: `translate(${anchor.x} ${anchor.y})` });
  switch (id) {
    case "magnifier":
      g.append(
        svgEl(doc, "line", {
          x1: -20,
          y1: 9.5,
          x2: -28.5,
          y2: 18,
          stroke: INK,
          "stroke-width": 4.4,
          "stroke-linecap": "round",
        }),
        svgEl(doc, "circle", {
          cx: -11.5,
          cy: 0,
          r: 12.2,
          fill: "rgba(255,255,255,0.22)",
          stroke: INK,
          "stroke-width": 3.1,
        }),
        svgEl(doc, "path", {
          d: "M -19.5 -4.2 A 9.2 9.2 0 0 1 -9.5 -8.8",
          fill: "none",
          stroke: WHITE,
          "stroke-width": 2,
          "stroke-linecap": "round",
        }),
      );
      break;
    case "square-glasses":
      g.append(
        svgEl(doc, "rect", {
          x: -23.5,
          y: -9.5,
          width: 20.5,
          height: 18,
          rx: 4.5,
          fill: "none",
          stroke: INK,
          "stroke-width": 3.1,
        }),
        svgEl(doc, "rect", {
          x: 3,
          y: -9.5,
          width: 20.5,
          height: 18,
          rx: 4.5,
          fill: "none",
          stroke: INK,
          "stroke-width": 3.1,
        }),
        svgEl(doc, "line", { x1: -3, y1: -1.5, x2: 3, y2: -1.5, stroke: INK, "stroke-width": 3.1 }),
        svgEl(doc, "line", {
          x1: -27,
          y1: -2,
          x2: -23.5,
          y2: -2,
          stroke: INK,
          "stroke-width": 2.6,
          "stroke-linecap": "round",
        }),
        svgEl(doc, "line", {
          x1: 23.5,
          y1: -2,
          x2: 27,
          y2: -2,
          stroke: INK,
          "stroke-width": 2.6,
          "stroke-linecap": "round",
        }),
      );
      break;
    case "round-glasses":
      g.append(
        svgEl(doc, "circle", {
          cx: -11.5,
          cy: 0,
          r: 10.2,
          fill: "none",
          stroke: INK,
          "stroke-width": 2.7,
        }),
        svgEl(doc, "circle", {
          cx: 11.5,
          cy: 0,
          r: 10.2,
          fill: "none",
          stroke: INK,
          "stroke-width": 2.7,
        }),
        svgEl(doc, "path", {
          d: "M -1.5 -1 Q 0 -3 1.5 -1",
          fill: "none",
          stroke: INK,
          "stroke-width": 2.6,
          "stroke-linecap": "round",
        }),
        svgEl(doc, "line", {
          x1: -25.5,
          y1: -2.2,
          x2: -21.5,
          y2: -1,
          stroke: INK,
          "stroke-width": 2.5,
          "stroke-linecap": "round",
        }),
        svgEl(doc, "line", {
          x1: 21.5,
          y1: -1,
          x2: 25.5,
          y2: -2.2,
          stroke: INK,
          "stroke-width": 2.5,
          "stroke-linecap": "round",
        }),
      );
      break;
    case "sunglasses": {
      const opacity = state === "failed" || state === "offline" ? 0.35 : 1;
      const dy = state === "blocked" ? 4.8 : 0;
      g.append(
        svgEl(doc, "g", { opacity, transform: `translate(0 ${dy})` }, [
          svgEl(doc, "rect", { x: -24.5, y: -9.5, width: 49, height: 3.4, rx: 1.5, fill: INK }),
          svgEl(doc, "path", {
            d: "M -23 -7.5 H -3 V 1.5 C -3 7.5 -7.5 10.5 -13 10.5 C -18.5 10.5 -23 7.5 -23 1.5 Z",
            fill: INK,
          }),
          svgEl(doc, "path", {
            d: "M 3 -7.5 H 23 V 1.5 C 23 7.5 18.5 10.5 13 10.5 C 7.5 10.5 3 7.5 3 1.5 Z",
            fill: INK,
          }),
          svgEl(doc, "polygon", { points: "-12,-5 -7,-5 -13,7.5 -17.5,7.5", fill: WHITE }),
          svgEl(doc, "polygon", { points: "14,-5 19,-5 13,7.5 8.5,7.5", fill: WHITE }),
        ]),
      );
      break;
    }
  }
  return g;
}

/**
 * @param {Document} doc
 * @param {string} id
 * @param {ShapeDef} shape
 * @param {string} state
 */
function buildHat(doc, id, shape, state) {
  if (id === "none") return svgEl(doc, "g");
  const t = shape.top;
  const s = shape.sides;
  const g = svgEl(doc, "g");
  switch (id) {
    case "captain":
      g.append(
        svgEl(doc, "g", { transform: `translate(${t.x} ${t.y}) rotate(${t.rot})` }, [
          svgEl(doc, "path", { d: "M -20 -6 L -14 -20 Q 0 -24 14 -20 L 20 -6 Z", fill: INK }),
          svgEl(doc, "path", {
            d: "M -17 -6.5 Q 0 -9.5 17 -6.5 L 16 -3 Q 0 -6 -16 -3 Z",
            fill: "#F6C945",
          }),
          svgEl(doc, "path", {
            d: "M -18 -3 Q 0 -5.5 18 -3 Q 15 4 0 4 Q -15 4 -18 -3 Z",
            fill: INK,
          }),
          svgEl(doc, "polygon", {
            points:
              "0,-18.5 1.8,-14.5 6,-14 2.8,-11.2 3.7,-7 0,-9.2 -3.7,-7 -2.8,-11.2 -6,-14 -1.8,-14.5",
            fill: "#FFD95A",
          }),
        ]),
      );
      break;
    case "hardhat":
      g.append(
        svgEl(doc, "g", { transform: `translate(${t.x} ${t.y - 1.5}) rotate(${t.rot * 0.5})` }, [
          svgEl(doc, "path", { d: "M -17.5 -2 A 17.5 17.5 0 0 1 17.5 -2 Z", fill: "#FFD644" }),
          svgEl(doc, "rect", {
            x: -4.2,
            y: -21,
            width: 8.4,
            height: 11,
            rx: 3.5,
            fill: "#FFCA28",
          }),
          svgEl(doc, "rect", {
            x: -21,
            y: -4,
            width: 42,
            height: 5.2,
            rx: 2.6,
            fill: "#F7C325",
          }),
          svgEl(doc, "path", {
            d: "M -4.2 -9.8 L -1 -6.5 L 5 -12.8",
            fill: "none",
            stroke: WHITE,
            "stroke-width": 2.6,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        ]),
      );
      break;
    case "headphones": {
      const topY = t.y - 14;
      const lx = s.lx - 0.5;
      const rx = s.rx + 0.5;
      const cy = s.y;
      g.append(
        svgEl(doc, "path", {
          d: `M ${lx} ${cy - 4} C ${lx - 1} ${topY}, ${rx + 1} ${topY}, ${rx} ${cy - 4}`,
          fill: "none",
          stroke: INK,
          "stroke-width": 3.5,
          "stroke-linecap": "round",
        }),
        svgEl(doc, "rect", {
          x: lx - 8.5,
          y: cy - 9,
          width: 8,
          height: 18,
          rx: 4,
          fill: "#5AD6A7",
        }),
        svgEl(doc, "rect", {
          x: rx + 0.5,
          y: cy - 9,
          width: 8,
          height: 18,
          rx: 4,
          fill: "#5AD6A7",
        }),
        svgEl(doc, "rect", {
          x: lx - 3,
          y: cy - 10.5,
          width: 5,
          height: 21,
          rx: 2.5,
          fill: INK,
        }),
        svgEl(doc, "rect", {
          x: rx - 2,
          y: cy - 10.5,
          width: 5,
          height: 21,
          rx: 2.5,
          fill: INK,
        }),
      );
      break;
    }
    case "postman":
      g.append(
        svgEl(
          doc,
          "g",
          { transform: `translate(${t.x} ${t.y + 1}) rotate(${t.rot === 0 ? 10 : t.rot})` },
          [
            svgEl(doc, "path", {
              d: "M -15 -3 C -15 -14 -5 -17 7 -15 C 14 -14 17 -9 16 -3 Z",
              fill: "#6C7BFF",
            }),
            svgEl(doc, "path", {
              d: "M -17 -3 Q 0 -6 16 -2 L 13 3.2 Q -2 1 -17 -1 Z",
              fill: "#4E5CE0",
            }),
            svgEl(doc, "path", {
              d: "M -15 -5.2 Q 1 -8.2 15 -4.6",
              fill: "none",
              stroke: "#A8B2FF",
              "stroke-width": 1.8,
            }),
          ],
        ),
      );
      break;
    case "books":
      g.append(
        svgEl(doc, "g", { transform: `translate(${t.x} ${t.y + 1})` }, [
          svgEl(doc, "rect", {
            x: -20,
            y: -9.5,
            width: 40,
            height: 9.5,
            rx: 2.5,
            fill: "#FF8566",
          }),
          svgEl(doc, "rect", {
            x: -16,
            y: -7.5,
            width: 34,
            height: 5.5,
            rx: 1.5,
            fill: WHITE,
          }),
          svgEl(doc, "rect", {
            x: -20,
            y: -9.5,
            width: 22,
            height: 9.5,
            rx: 2.5,
            fill: "#FF8566",
          }),
          svgEl(doc, "rect", {
            x: -17,
            y: -18.5,
            width: 32,
            height: 8.8,
            rx: 2.5,
            fill: "#FFD95A",
          }),
          svgEl(doc, "rect", {
            x: -13,
            y: -16.6,
            width: 26,
            height: 5,
            rx: 1.4,
            fill: WHITE,
          }),
          svgEl(doc, "rect", {
            x: -17,
            y: -18.5,
            width: 17,
            height: 8.8,
            rx: 2.5,
            fill: "#FFD95A",
          }),
        ]),
      );
      break;
    case "windup": {
      const inner = svgEl(doc, "g", { class: state === "working" ? "cr-key-wiggle" : undefined }, [
        svgEl(doc, "rect", { x: -2.6, y: -14, width: 5.2, height: 15, rx: 2, fill: "#EBB835" }),
        svgEl(doc, "circle", {
          cx: -8,
          cy: -16.5,
          r: 6.5,
          fill: "none",
          stroke: "#EBB835",
          "stroke-width": 4,
        }),
        svgEl(doc, "circle", {
          cx: 8,
          cy: -16.5,
          r: 6.5,
          fill: "none",
          stroke: "#EBB835",
          "stroke-width": 4,
        }),
      ]);
      g.append(svgEl(doc, "g", { transform: `translate(${t.x} ${t.y})` }, [inner]));
      break;
    }
  }
  return g;
}

/**
 * @param {Document} doc
 * @param {string} id
 * @param {ShapeDef} shape
 */
function buildRoleBadge(doc, id, shape) {
  if (id === "none") return svgEl(doc, "g");
  const b = shape.badge;
  const g = svgEl(doc, "g", { transform: `translate(${b.x} ${b.y})` });
  if (id === "shield") {
    g.append(
      svgEl(doc, "path", {
        d: "M 0 -9.5 L 8.2 -6.5 V 1 C 8.2 6.2 4.3 9.5 0 11.2 C -4.3 9.5 -8.2 6.2 -8.2 1 V -6.5 Z",
        fill: "#FFD644",
      }),
      svgEl(doc, "path", {
        d: "M 0 -6.8 L 5.8 -4.6 V 0.8 C 5.8 4.6 3.1 7.1 0 8.5 C -3.1 7.1 -5.8 4.6 -5.8 0.8 V -4.6 Z",
        fill: "none",
        stroke: INK,
        "stroke-width": 2,
      }),
    );
  } else if (id === "envelope") {
    g.append(
      svgEl(doc, "g", { transform: "rotate(-12)" }, [
        svgEl(doc, "rect", {
          x: -11,
          y: -7.5,
          width: 22,
          height: 15,
          rx: 2.3,
          fill: WHITE,
          stroke: "#94A3B8",
          "stroke-width": 1.8,
        }),
        svgEl(doc, "path", {
          d: "M -10 -6.5 L 0 2 L 10 -6.5",
          fill: "none",
          stroke: "#94A3B8",
          "stroke-width": 1.8,
          "stroke-linejoin": "round",
        }),
      ]),
    );
  }
  return g;
}

/**
 * Builds the inner layered critter `<g>` in `0..100` space (with offline duck-down offset).
 * @param {Document} doc
 * @param {SeatAvatarConfig} cfg
 * @param {string} state
 */
function buildCritterGroup(doc, cfg, state) {
  const shape = shapeOf(cfg.shape);
  const skin = SKIN_BY_ID[cfg.skin] ?? /** @type {AvatarSkin} */ (AVATAR_SKINS[0]);
  const isOffline = state === "offline";
  const fill = isOffline ? OFFLINE_FILL : skin.hex;
  const rim = isOffline ? undefined : skin.rim;

  const duckY = isOffline ? 9 : 0;
  const inner = svgEl(doc, "g", {
    class: state === "working" ? "cr-peek-body is-working" : "cr-peek-body",
    ...(duckY !== 0 ? { transform: `translate(0 ${duckY})` } : {}),
  });

  inner.append(
    shape.draw(doc, fill, rim),
    buildEyes(doc, cfg.eyes, state, shape.eyes, cfg.eyewear === "sunglasses"),
    buildEyewear(doc, cfg.eyewear, shape.eyes, state),
    buildHat(doc, cfg.hat, shape, state),
    buildRoleBadge(doc, cfg.badge, shape),
  );
  return inner;
}

/**
 * Creates a standalone GrokBot-peeking SVG (`y=6..77` framed flush to the bottom rim, showing
 * ~68%-75% of the plump silhouette emerging from the bottom edge).
 * @param {Document} doc
 * @param {SeatAvatarConfig} cfg
 * @param {{ size?: number, state?: string }} [opts]
 */
export function createCritterPeekSvg(doc, cfg, opts = {}) {
  const size = opts.size ?? 28;
  const state = opts.state ?? "idle";
  return svgEl(
    doc,
    "svg",
    {
      viewBox: "11 9 78 66",
      width: size,
      height: size,
      preserveAspectRatio: "xMidYMax meet",
      class: "cr-svg",
      "aria-hidden": "true",
    },
    [buildCritterGroup(doc, cfg, state)],
  );
}

/**
 * Creates an HTML warm-porcelain peeking medallion (or interactive button trigger) for
 * drawers, Threads bubbles, and overlay rows.
 * @param {Document} doc
 * @param {SeatAvatarConfig} cfg
 * @param {{
 *   size?: number,
 *   state?: string,
 *   shape?: "squircle" | "circle",
 *   interactive?: boolean,
 *   title?: string,
 *   className?: string,
 * }} [opts]
 */
export function createAvatarMedallion(doc, cfg, opts = {}) {
  const size = opts.size ?? 28;
  const state = opts.state ?? "idle";
  const isCircle = opts.shape === "circle";
  const tag = opts.interactive ? "button" : "span";
  const el = doc.createElement(tag);
  if (el instanceof HTMLButtonElement) el.type = "button";
  el.className = [
    "cr-medallion",
    isCircle ? "is-circle" : "is-squircle",
    opts.interactive ? "is-interactive" : "",
    state === "blocked" ? "is-blocked" : state === "failed" ? "is-failed" : "",
    opts.className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  el.style.width = `${size}px`;
  el.style.height = `${size}px`;
  if (opts.title) el.title = opts.title;
  el.append(createCritterPeekSvg(doc, cfg, { size, state }));
  return el;
}

/**
 * Appends a GrokBot-peeking critter medallion inside an existing SVG `<g>` (used directly
 * inside the Territory Canvas seat pods). Clips cleanly at the bottom edge of `(x, y, w, h)`.
 * @param {Document} doc
 * @param {Element} parent
 * @param {SeatAvatarConfig} cfg
 * @param {{ x: number, y: number, w: number, h: number, rx?: number, state?: string, seat?: string }} opts
 */
export function appendSvgPeekingAvatar(doc, parent, cfg, opts) {
  const { x, y, w, h, state = "idle" } = opts;
  const rx = opts.rx ?? 6;
  const clipId = `cr-pod-clip-${++clipSeq}`;

  const wrap = svgEl(doc, "g", {
    class: `t-avatar-slot${state === "blocked" ? " is-blocked" : state === "failed" ? " is-failed" : ""}`,
    ...(opts.seat ? { "data-avatar-seat": opts.seat } : {}),
  });

  // Recessed warm-porcelain well matching Batolin's `--bg-well` surface
  wrap.append(
    svgEl(doc, "defs", {}, [
      svgEl(doc, "clipPath", { id: clipId }, [
        svgEl(doc, "rect", { x, y, width: w, height: h, rx }),
      ]),
    ]),
    svgEl(doc, "rect", {
      x,
      y,
      width: w,
      height: h,
      rx,
      class: "t-avatar-well",
    }),
  );

  // Map internal `x: 11..89` (78) and `y: 9..75` (66) flush to the bottom rim for GrokBot peeking
  const scale = Math.min(w / 78, h / 66);
  const tx = x + (w - 78 * scale) / 2 - 11 * scale;
  const ty = y + h - 75 * scale;

  const clipped = svgEl(doc, "g", { "clip-path": `url(#${clipId})` }, [
    svgEl(
      doc,
      "g",
      {
        class: "t-avatar-lift",
        transform: `translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${scale.toFixed(4)})`,
      },
      [buildCritterGroup(doc, cfg, state)],
    ),
  ]);
  wrap.append(clipped);

  // Subtle hairline top rim over the clipped edge so the peeking silhouette sits behind the bezel
  wrap.append(
    svgEl(doc, "rect", {
      x,
      y,
      width: w,
      height: h,
      rx,
      class: "t-avatar-rim",
      "pointer-events": "none",
    }),
  );

  parent.append(wrap);
  return wrap;
}
