// batolin ui's board canvas renderer (split across canvas-shared, canvas-camera,
// triage-dock, perm-inspector, constellation, and timeline-rail; re-exported here).
// Pure DOM & SVG node construction (createElementNS) — zero string-to-HTML, 100% CSP compliant.

export {
  initAmbientCanvas,
  initCanvasPanZoom,
  renderCanvasMiniMap,
} from "./canvas-camera.js";
export {
  captureSvgRects,
  emitTargetRipple,
  isSeatOffline,
  launchSignalPulse,
  markSeats,
  playSvgFlip,
  prefersReducedMotion,
  SEAT_STATE_TEXT,
  seatStateLabel,
} from "./canvas-shared.js";
export { renderConstellationCosmos } from "./constellation.js";
export { renderPermissionInspector } from "./perm-inspector.js";
export {
  nextTimelineSize,
  parseTimelineSizePref,
  renderTimelineRail,
  syncTimelineDockSize,
  TIMELINE_SIZE_PREF_KEY,
} from "./timeline-rail.js";
export { renderTriageDock } from "./triage-dock.js";

import { appendSvgPeekingAvatar, getAvatarRevision, getSeatAvatar } from "./avatars.js";
import { buildBoardPairEdges } from "./board-edges.js";
import { renderCanvasMiniMap } from "./canvas-camera.js";
import {
  emitTargetRipple,
  intakeWedgePoints,
  isSeatOffline,
  octagonPoints,
  seatStateLabel,
  svgEl,
  te,
} from "./canvas-shared.js";
import { describeReplyBlocked, describeSeatOpenExposure } from "./capabilities.js";
import {
  clip,
  contextReading,
  formatSeatHeading,
  isForeignSeat,
  isSeatOnThisComputer,
  seatBackground,
  seatDisplayInfo,
  shortUserHandle,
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
import { ANOTHER_COMPUTER, isElsewhereUnnamed } from "./not-delivered.js";
import { quoted, visible } from "./text.js";
import {
  accountQuotaPools,
  activeFlowEdges,
  descendants,
  evaluatePermissions,
  formatWildcardTagTitle,
  isOwnSeat,
  openGates,
  resolveSeatUser,
  rootOf,
} from "./threads.js";
import { formatSeatClosedTooltip, parseSeatClosed } from "./work-hours.js";

/**
 * @type {WeakMap<HTMLElement, {
 *   sig: string,
 *   lay: import("./graph.js").TerritoryLayout,
 *   ctxRef: { current: any },
 * }>}
 */
const TERRITORY_RENDER_CACHE = new WeakMap();

/**
 * Persistent zero-reflow tooltip controller keyed by `tooltipEl` so consecutive `mousemove`
 * events across a card update only a GPU-composited `translate3d` transform once per frame.
 * @type {WeakMap<HTMLElement, {
 *   headEl: HTMLElement,
 *   subEl: HTMLElement,
 *   lastKey: string,
 *   vpRect: { left: number, top: number, width: number, height: number },
 *   vpAt: number,
 *   sizeCache: Map<string, { w: number, h: number }>,
 *   tipW: number,
 *   tipH: number,
 *   rafId: number,
 *   pendingX: number,
 *   pendingY: number,
 * }>}
 */
const TOOLTIP_STATE = new WeakMap();

/** @type {Record<"hold" | "passive" | "turn" | "now", number>} */
const DELIVER_RANK = { hold: 0, passive: 1, turn: 2, now: 3 };

/**
 * @typedef {{
 *   target: string,
 *   effect: "allow" | "partial" | "deny" | "isolated",
 *   maxDeliver: "hold" | "passive" | "turn" | "now" | null,
 *   canManage: boolean,
 *   boundary: "same_user" | "cross_user",
 *   ruleSource: string,
 *   bypassWarning: boolean,
 *   allowedCount: number,
 *   deniedCount: number,
 *   isolatedCount: number,
 *   total: number,
 *   summary: string,
 * }} GroupPermissionRelation
 */

/**
 * Formats a permission relation for tooltips so mixed group/pool permissions explicitly report
 * counts (e.g. `"2 of 5 seats may"`) instead of plain `"Allowed"`.
 * @param {{
 *   effect: "allow" | "partial" | "deny" | "isolated",
 *   maxDeliver: "hold" | "passive" | "turn" | "now" | null,
 *   allowedCount?: number,
 *   total?: number,
 * } | null} rel
 * @returns {string}
 */
function formatPermRelationSummary(rel) {
  if (rel === null) return "Isolated";
  if (rel.effect === "partial") {
    return `${rel.allowedCount ?? 0} of ${rel.total ?? 0} seats may`;
  }
  if (rel.effect === "allow") {
    return `Allowed (${rel.maxDeliver ?? "turn"})`;
  }
  if (rel.effect === "deny") return "Denied";
  return "Isolated";
}

/**
 * Aggregates outgoing write permissions from a selected device group or pool (`actorSeats`) to
 * `toName`. Distinguishes unanimous allow (`"allow"`) from mixed seat permissions (`"partial"`,
 * e.g. `"2 of 5 seats may"`) so the read-only rules view never labels a mixed group plain
 * `"Allowed"`.
 *
 * @param {Record<string, unknown> | null} rules
 * @param {Map<string, Record<string, unknown>>} objects
 * @param {string} me
 * @param {readonly string[]} actorSeats
 * @param {string} toName
 * @param {import("./threads.js").RuleContextOptions & {
 *   matrices?: Map<string, ReturnType<typeof evaluatePermissions>>,
 * }} [opts]
 * @returns {GroupPermissionRelation | null}
 */
export function summarizeGroupPermission(rules, objects, me, actorSeats, toName, opts = {}) {
  const actors = [...new Set(actorSeats)].filter((s) => s !== toName);
  if (actors.length === 0) return null;

  const { matrices, ...ruleCtx } = opts;
  /** @type {import("./threads.js").PermissionRelation[]} */
  const rels = [];
  for (const src of actors) {
    let m = matrices?.get(src);
    if (m === undefined) {
      m = evaluatePermissions(rules, objects, me, src, {
        ...ruleCtx,
        localDevice: ruleCtx.localDevice ?? null,
      });
      matrices?.set(src, m);
    }
    const r = m.outgoing.get(toName);
    if (r !== undefined) rels.push(r);
  }
  if (rels.length === 0) return null;

  let allowedCount = 0;
  let deniedCount = 0;
  let isolatedCount = 0;
  /** @type {"hold" | "passive" | "turn" | "now" | null} */
  let minDeliver = null;
  let allCanManage = true;
  /** @type {"same_user" | "cross_user"} */
  let boundary = "same_user";
  /** @type {string[]} */
  const sources = [];
  for (const r of rels) {
    if (r.boundary === "cross_user") boundary = "cross_user";
    if (!r.canManage) allCanManage = false;
    if (r.ruleSource && !sources.includes(r.ruleSource)) sources.push(r.ruleSource);
    if (r.effect === "allow") {
      allowedCount++;
      if (
        r.maxDeliver !== null &&
        (minDeliver === null || DELIVER_RANK[r.maxDeliver] < DELIVER_RANK[minDeliver])
      ) {
        minDeliver = r.maxDeliver;
      }
    } else if (r.effect === "deny") {
      deniedCount++;
    } else {
      isolatedCount++;
    }
  }

  const total = rels.length;
  if (allowedCount === total) {
    const maxDeliver = minDeliver ?? "turn";
    return {
      target: toName,
      effect: "allow",
      maxDeliver,
      canManage: allCanManage,
      boundary,
      ruleSource: sources.length === 1 ? (sources[0] ?? "group rule") : "group rules",
      bypassWarning: false,
      allowedCount,
      deniedCount,
      isolatedCount,
      total,
      summary: `Allowed (${maxDeliver})`,
    };
  }
  if (allowedCount > 0) {
    /** @type {string[]} */
    const blockedParts = [];
    if (deniedCount > 0) blockedParts.push(`${deniedCount} denied`);
    if (isolatedCount > 0) blockedParts.push(`${isolatedCount} isolated`);
    return {
      target: toName,
      effect: "partial",
      maxDeliver: null,
      canManage: false,
      boundary,
      ruleSource: blockedParts.length > 0 ? blockedParts.join(", ") : "mixed seat rules",
      bypassWarning: false,
      allowedCount,
      deniedCount,
      isolatedCount,
      total,
      summary: `${allowedCount} of ${total} seats may`,
    };
  }

  const effect = deniedCount > 0 ? "deny" : "isolated";
  const ruleSource =
    deniedCount > 0 && isolatedCount > 0
      ? `${deniedCount} denied, ${isolatedCount} isolated`
      : sources.length === 1
        ? (sources[0] ?? "group rule")
        : effect === "deny"
          ? "denied for all seats"
          : "isolated";
  return {
    target: toName,
    effect,
    maxDeliver: null,
    canManage: allCanManage,
    boundary,
    ruleSource,
    bypassWarning: false,
    allowedCount,
    deniedCount,
    isolatedCount,
    total,
    summary: effect === "deny" ? "Denied" : "Isolated",
  };
}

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
 *   clearFocusBtn: HTMLButtonElement,
 *   resetPosBtn: HTMLButtonElement,
 *   objects: Map<string, Record<string, unknown>>,
 *   line?: string | null,
 *   lineRole?: "owner" | "collaborator" | "unknown",
 *   rules: Record<string, unknown> | null,
 *   messages: Map<string, import("./threads.js").Envelope>,
 *   threads: Map<string, import("./threads.js").Thread>,
 *   seenPairs: Set<string>,
 *   rejectedMessages?: Iterable<{ type?: string, messageId: string, line?: string, seat: string | null, reason: string, from?: string | null }>,
 *   sent?: Iterable<{ from: string, to: string, ts: number }>,
 *   localDevice: string,
 *   me: string,
 *   localAccounts?: readonly Record<string, unknown>[],
 *   lens: "flow" | "perm",
 *   permActor: string,
 *   permActorMembers?: readonly string[],
 *   permReadOnly?: boolean,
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
 *   wildcardDevices?: ReadonlySet<string> | ReadonlyMap<string, readonly string[]>,
 *   ephemeralSeats?: ReadonlySet<string> | ReadonlyMap<string, { taskTitle?: string }>,
 *   replyBlockedCauses?: ReadonlyMap<string, string> | null,
 *   collaborators?: import("./perm-inspector.js").CollaboratorLineInfo | null,
 *   renderRev?: string,
 *   getCamera: () => { tx: number, ty: number, scale: number },
 *   onPanToSvg: (svgX: number, svgY: number, svgW: number, svgH: number) => void,
 *   onInteractionChange: (active: boolean) => void,
 *   onOffsetsChanged: (lay?: import("./graph.js").TerritoryLayout) => void,
 *   onSelectSeat: (seat: string) => void,
 *   onCustomizeAvatar?: (seat: string, triggerEl: Element) => void,
 *   onClickOperator: () => void,
 *   onAddAgent?: (opts: { device?: string | null, remote?: boolean }) => void,
 *   onImportSeats?: () => void,
 *   onSelectPermActor: (actor: string, dryTarget?: string) => void,
 *   onSelectPermGroup?: (groupKey: string, members: string[]) => void,
 *   onInspectRuleAction?: (fromSeats: string[], toSeat: string) => void,
 *   onInspectAirlock: (gate: { fromUser: string, toUser: string, maxDeliver: string, seats: string[] }) => void,
 *   onToggleNodeSelect: (key: string) => void,
 *   onPortConnect: (fromSeat: string, toSeat: string) => void,
 *   onPortClick?: (seat: string, triggerEl?: Element | null) => void,
 *   onTogglePool: (poolKey: string) => void,
 *   onFoldPools?: (poolKeys: string[]) => void,
 *   onCollapseAllPools?: () => void,
 *   onToggleCollabVis: (user: string) => void,
 *   onHoverAccount: (acctId: string | null) => void,
 *   onClickAccount: (acctId: string) => void,
 * }} ctx
 * @returns {import("./graph.js").TerritoryLayout}
 */
export function renderTerritoryCanvas(ctx) {
  const { doc, graphHost, viewportEl, minimapEl, tooltipEl, metaEl, accountRailEl, lineBadgesEl } =
    ctx;
  const isPerm = ctx.lens === "perm";

  const rawVpW = Number.isFinite(viewportEl.clientWidth) ? viewportEl.clientWidth : 960;
  const vpW = Math.max(820, Math.round(rawVpW - 24));
  const allObjs = [...ctx.objects.values()];
  const seats = allObjs.filter((o) => "instance" in o);
  const ruleOpts = {
    localDevice: ctx.localDevice,
    ...(ctx.lineRole === "owner" || ctx.lineRole === "collaborator" ? { role: ctx.lineRole } : {}),
  };
  const gates = openGates(ctx.rules, allObjs, ctx.me, ruleOpts);
  const flowEdges = activeFlowEdges(
    ctx.messages.values(),
    ctx.threads,
    ctx.highlightedThread,
    ctx.objects,
    ctx.me,
    ctx.localDevice,
    { sent: ctx.sent ?? [] },
  );
  const rejectedList = ctx.rejectedMessages ? [...ctx.rejectedMessages] : [];
  const pairModel = buildBoardPairEdges({
    objects: allObjs,
    rules: ctx.rules,
    me: ctx.me,
    localDevice: ctx.localDevice,
    line: ctx.line ?? null,
    lineRole: ctx.lineRole ?? "unknown",
    flowEdges,
    messages: ctx.messages.values(),
    seenPairs: ctx.seenPairs,
    rejectedMessages: rejectedList,
  });
  const acctPools = accountQuotaPools(
    allObjs,
    ctx.me,
    ctx.localAccounts,
    undefined,
    ctx.localDevice,
  );

  /**
   * Computes which seats are highlighted (and therefore not dimmed) when a thread or account is
   * focused in the flow lens.
   * @param {typeof ctx} c
   * @param {import("./threads.js").AccountPool[]} pools
   * @returns {Set<string> | null}
   */
  const computeHiSeats = (c, pools) => {
    if (c.lens === "perm") return null;
    if (c.highlightedThread !== null && c.threads.has(c.highlightedThread)) {
      const rId = rootOf(c.threads, c.highlightedThread);
      const tree = [c.threads.get(rId), ...descendants(c.threads, rId).map((d) => d.thread)];
      /** @type {Set<string>} */
      const set = new Set();
      for (const th of tree) {
        if (th === undefined) continue;
        for (const p of th.participants) set.add(p);
      }
      return set;
    }
    if (c.highlightAccount !== null) {
      const pool = pools.find((p) => p.id === c.highlightAccount);
      return pool !== undefined ? new Set(pool.seats) : null;
    }
    return null;
  };
  const hiSeats = computeHiSeats(ctx, acctPools);

  /** @param {typeof ctx} c */
  const buildCanvasSig = (c) => {
    const wcSig =
      c.wildcardDevices instanceof Map
        ? [...c.wildcardDevices.entries()]
            .map(([k, v]) => `${k}:${v.join("+")}`)
            .sort()
            .join(",")
        : c.wildcardDevices
          ? [...c.wildcardDevices].sort().join(",")
          : "";
    const ephSig =
      c.ephemeralSeats instanceof Map
        ? [...c.ephemeralSeats.entries()]
            .map(([k, v]) => `${k}:${v?.taskTitle ?? ""}`)
            .sort()
            .join(",")
        : c.ephemeralSeats
          ? [...c.ephemeralSeats].sort().join(",")
          : "";
    const rbPrefix = `${c.line ?? ""}\0`;
    const rbSig =
      c.replyBlockedCauses instanceof Map
        ? [...c.replyBlockedCauses.entries()]
            .filter(([k]) => k.startsWith(rbPrefix))
            .map(([k, v]) => `${k}:${v}`)
            .sort()
            .join(",")
        : "";
    const objsSig = [...c.objects.values()]
      .sort((a, b) => String(a["seat"] ?? "").localeCompare(String(b["seat"] ?? "")))
      .map((o) => JSON.stringify(o))
      .join(";");
    const curFlows =
      c === ctx
        ? flowEdges
        : activeFlowEdges(
            c.messages.values(),
            c.threads,
            c.highlightedThread,
            c.objects,
            c.me,
            c.localDevice,
            { sent: c.sent ?? [] },
          );
    const flowSig = curFlows
      .map(
        (f) =>
          `${f.id}:${f.boundary}:${f.conditional ? 1 : 0}:${f.waitCount}:${f.live ? 1 : 0}:${f.highlighted ? 1 : 0}:${f.quietMs === null || f.quietMs === undefined ? 0 : f.quietMs >= 6000 ? 2 : 1}`,
      )
      .join(";");
    const curPools =
      c === ctx
        ? acctPools
        : accountQuotaPools(
            [...c.objects.values()],
            c.me,
            c.localAccounts,
            undefined,
            c.localDevice,
          );
    const curHiSeats = c === ctx ? hiSeats : computeHiSeats(c, curPools);
    const hiSeatsSig = curHiSeats !== null ? [...curHiSeats].sort().join("+") : "";
    return [
      c.renderRev ?? "",
      getAvatarRevision(),
      vpW,
      c.line ?? "",
      c.me,
      c.localDevice,
      c.lens,
      c.permActor,
      (c.permActorMembers ?? []).join(","),
      c.permReadOnly ? 1 : 0,
      c.permAnimateDraw ? 1 : 0,
      c.permDryTarget ?? "",
      c.permDryVerdict ?? "",
      c.showRules ? 1 : 0,
      c.activeOnly ? 1 : 0,
      c.selectedSeat ?? "",
      [...c.selectedNodes].sort().join(","),
      c.highlightedThread ?? "",
      c.highlightAccount ?? "",
      [...c.expandedPools].sort().join(","),
      [...c.collabVisibility.entries()]
        .map(([k, v]) => `${k}:${v}`)
        .sort()
        .join(","),
      [...c.nodeOffsets.entries()]
        .map(([k, v]) => `${k}:${Math.round(v.dx)},${Math.round(v.dy)}`)
        .sort()
        .join(","),
      c.primarySeats ? [...c.primarySeats].sort().join(",") : "",
      wcSig,
      ephSig,
      rbSig,
      [...c.seenPairs].sort().join(","),
      c.messages.size,
      (c === ctx ? rejectedList : c.rejectedMessages ? [...c.rejectedMessages] : [])
        .map((r) => `${r.messageId}:${r.seat ?? ""}:${r.reason}`)
        .sort()
        .join(","),
      c.rules !== null ? JSON.stringify(c.rules) : "",
      typeof c.onAddAgent === "function" ? 1 : 0,
      typeof c.onImportSeats === "function" ? 1 : 0,
      typeof c.onCollapseAllPools === "function" ? 1 : 0,
      typeof c.onCustomizeAvatar === "function" ? 1 : 0,
      c.collaborators ? JSON.stringify(c.collaborators) : "",
      objsSig,
      flowSig,
      hiSeatsSig,
    ].join("|");
  };

  /**
   * Keeps lightweight HTML HUD elements (`#line-badges`, `#canvas-meta`, `#account-rail`) in sync
   * across both SVG cache hits and full mounts so async quota refreshes never rebuild the SVG.
   * @param {import("./graph.js").TerritoryLayout} curLay
   * @param {{ current: typeof ctx }} activeCtxRef
   */
  const syncHudChrome = (curLay, activeCtxRef) => {
    const activeLive = () => /** @type {typeof ctx} */ (activeCtxRef.current);
    const ownDevCount = new Set(
      seats
        .filter((s) => isOwnSeat(s, ctx.me, ctx.localDevice))
        .map((s) =>
          typeof s["device_name"] === "string" && s["device_name"] !== ""
            ? s["device_name"]
            : ctx.localDevice,
        ),
    ).size;
    const selfKey = ctx.me !== "" && ctx.me !== "you" && ctx.me !== "operator" ? ctx.me : "\0self";
    const uCount = curLay.team
      ? new Set([
          selfKey,
          ...seats.map((s) => {
            if (!isForeignSeat(s, ctx.me, ctx.localDevice)) return selfKey;
            const u = resolveSeatUser(s, ctx.me, ctx.localDevice);
            return u.startsWith("\0") ? "\0unknown" : u;
          }),
          ...(curLay.foreignOperators ?? []).map((f) =>
            f.user === "unknown" ? "\0unknown" : f.user,
          ),
        ]).size
      : 0;
    const badgeSig = `canvas:${curLay.mode}:${ownDevCount}:${uCount}`;
    const badgesEmpty =
      (lineBadgesEl.children?.length ?? lineBadgesEl.childNodes?.length ?? 0) === 0;
    if (badgesEmpty || lineBadgesEl.dataset["badgeSig"] !== badgeSig) {
      lineBadgesEl.dataset["badgeSig"] = badgeSig;
      lineBadgesEl.replaceChildren();
      const modeChip = doc.createElement("span");
      modeChip.className = `lb-chip ${curLay.mode === "star" ? "is-star" : "is-mesh"}`;
      modeChip.title = curLay.mode === "star" ? "Star topology (star.hub)" : "Mesh topology";
      modeChip.append(iconEl(doc, curLay.mode === "star" ? "hub" : "mesh", { size: 11 }));
      lineBadgesEl.append(modeChip);

      if (ownDevCount > 1) {
        const dc = doc.createElement("span");
        dc.className = "lb-chip";
        dc.title = `${ownDevCount} devices`;
        dc.append(iconEl(doc, "server", { size: 11 }), te(doc, "span", String(ownDevCount)));
        lineBadgesEl.append(dc);
      }
      if (curLay.team) {
        const uc = doc.createElement("span");
        uc.className = "lb-chip";
        uc.title = `${uCount} people (isolated + open gates)`;
        uc.append(iconEl(doc, "gate", { size: 11 }), te(doc, "span", String(uCount)));
        lineBadgesEl.append(uc);
      }
    }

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
    // Single expanded pools fold directly from their local enclosure header chip; show the global
    // "Fold all" pill only when 2+ pools are expanded on the current line (never leaks across lines).
    const activeExpandedPools = curLay.enclosures.reduce(
      (acc, e) => acc + (e.expandedPools?.length ?? 0),
      0,
    );
    const canFold = activeExpandedPools >= 2 && typeof ctx.onCollapseAllPools === "function";
    const metaSig = `${cWork}:${cIdle}:${cBlock}:${cFail}:${canFold ? activeExpandedPools : 0}`;
    if (metaEl.dataset["metaSig"] !== metaSig) {
      metaEl.dataset["metaSig"] = metaSig;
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
      addPill("working", cWork, `${cWork} working`);
      addPill("idle", cIdle, `${cIdle} idle`);
      addPill("blocked", cBlock, `${cBlock} blocked`);
      addPill("failed", cFail, `${cFail} failed`);
      if (canFold) {
        const foldBtn = doc.createElement("button");
        foldBtn.type = "button";
        foldBtn.className = "pool-collapse-pill";
        foldBtn.title = "Fold all expanded pools on this line";
        foldBtn.textContent = `Fold all (${activeExpandedPools})`;
        foldBtn.addEventListener("click", () => activeLive().onCollapseAllPools?.());
        metaEl.append(foldBtn);
      }
    }

    const railSig =
      acctPools.length === 0
        ? "empty"
        : `${ctx.highlightAccount ?? ""}|${acctPools
            .map(
              (p) =>
                `${p.id}:${p.label}:${p.accountPath ?? ""}:${p.level}:${p.usedPct ?? ""}:${p.sub}:${p.observedLabel ?? ""}:${p.detail}:${p.seats.join("+")}`,
            )
            .join(";")}`;
    if (accountRailEl.dataset["railSig"] !== railSig) {
      accountRailEl.dataset["railSig"] = railSig;
      const stageParent = accountRailEl.parentElement ?? accountRailEl.parentNode;
      const stageCls =
        stageParent !== null && stageParent !== undefined && "classList" in stageParent
          ? /** @type {HTMLElement} */ (stageParent).classList
          : null;
      if (acctPools.length === 0) {
        accountRailEl.hidden = true;
        stageCls?.remove("has-account-rail");
        accountRailEl.replaceChildren();
      } else {
        accountRailEl.hidden = false;
        stageCls?.add("has-account-rail");
        accountRailEl.replaceChildren();
        const lbl = doc.createElement("span");
        lbl.className = "ar-label";
        lbl.title = "Shared account quota pools (hover or click to highlight)";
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
          const pathNote =
            pool.accountPath !== null && pool.accountPath !== pool.label
              ? ` (${pool.accountPath})`
              : "";
          chip.title = visible(
            `${pool.label}${pathNote} · ${pool.detail} · seats: ${pool.seats.join(", ")} (click to lock highlight)`,
          );
          const shortLbl = pool.label.replace(/^~\/\.?/, "").replace(/^gemini\//, "");
          const quotaText = pool.observedLabel ? `${pool.sub} · ${pool.observedLabel}` : pool.sub;
          chip.append(
            iconEl(doc, hostIconName(pool.host), { size: 12 }),
            te(doc, "span", shortLbl),
          );
          if (pool.usedPct !== null) {
            const meter = doc.createElement("span");
            meter.className = "ar-meter";
            const fill = doc.createElement("i");
            fill.style.width = `${pool.usedPct}%`;
            meter.append(fill);
            chip.append(meter);
          }
          chip.append(
            te(doc, "span", quotaText, { className: "ar-quota" }),
            te(doc, "span", `×${pool.seats.length}`, { className: "ar-cnt" }),
          );
          chip.addEventListener("mouseenter", () => activeLive().onHoverAccount(pool.id));
          chip.addEventListener("mouseleave", () => activeLive().onHoverAccount(null));
          chip.addEventListener("click", () => activeLive().onClickAccount(pool.id));
          accountRailEl.append(chip);
        }
      }
    }

    const restNoteEl = doc.getElementById("board-rest-note");
    if (restNoteEl !== null) {
      const nextNote =
        activeLive().lens === "perm" || curLay.restSummary === ""
          ? ""
          : visible(curLay.restSummary);
      restNoteEl.hidden = nextNote === "";
      if (restNoteEl.textContent !== nextNote) {
        restNoteEl.textContent = nextNote;
        restNoteEl.title = nextNote;
      }
    }
  };

  const sig = buildCanvasSig(ctx);
  const hit = TERRITORY_RENDER_CACHE.get(graphHost);
  if (hit !== undefined && hit.sig === sig && graphHost.firstChild !== null) {
    hit.ctxRef.current = ctx;
    syncHudChrome(hit.lay, hit.ctxRef);
    ctx.clearFocusBtn.hidden =
      ctx.highlightedThread === null && ctx.highlightAccount === null && !ctx.activeOnly;
    ctx.resetPosBtn.hidden = ctx.nodeOffsets.size === 0;
    renderCanvasMiniMap(doc, minimapEl, hit.lay, viewportEl, ctx.getCamera(), ctx.onPanToSvg);
    return hit.lay;
  }

  const ctxRef = { current: ctx };
  const live = () => /** @type {typeof ctx} */ (ctxRef.current);

  const ensureTipState = () => {
    let st = TOOLTIP_STATE.get(tooltipEl);
    if (st === undefined) {
      st = {
        headEl: te(doc, "div", "", { className: "tt-head" }),
        subEl: te(doc, "div", "", { className: "tt-sub" }),
        lastKey: "",
        vpRect: { left: 0, top: 0, width: 1200, height: 600 },
        vpAt: 0,
        sizeCache: new Map(),
        tipW: 200,
        tipH: 48,
        rafId: 0,
        pendingX: 0,
        pendingY: 0,
      };
      TOOLTIP_STATE.set(tooltipEl, st);
    }
    return st;
  };
  const hideTip = () => {
    const st = TOOLTIP_STATE.get(tooltipEl);
    if (st !== undefined && st.rafId !== 0) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(st.rafId);
      st.rafId = 0;
    }
    tooltipEl.hidden = true;
  };
  hideTip();
  if (viewportEl.dataset["tipWired"] !== "1") {
    viewportEl.dataset["tipWired"] = "1";
    viewportEl.addEventListener("mouseleave", hideTip);
  }
  const isSinglePermActor = ctx.permActor === "__person__" || ctx.objects.has(ctx.permActor);
  const permMatrix =
    isPerm && isSinglePermActor
      ? evaluatePermissions(ctx.rules, ctx.objects, ctx.me, ctx.permActor, ruleOpts)
      : null;

  ctx.clearFocusBtn.hidden =
    ctx.highlightedThread === null && ctx.highlightAccount === null && !ctx.activeOnly;
  ctx.resetPosBtn.hidden = ctx.nodeOffsets.size === 0;

  const computeLayout = () =>
    territoryLayout({
      objects: allObjs,
      rules: live().rules,
      localDevice: live().localDevice,
      me: live().me,
      width: vpW,
      seenPairs: live().seenPairs,
      expandedPools: live().expandedPools,
      collabVisibility: live().collabVisibility,
      openGatesList: gates,
      flowEdges,
      pairModel,
      nodeOffsets: live().nodeOffsets,
      collaborators: live().collaborators ?? null,
    });

  /**
   * Positions `#canvas-tooltip` strictly on the GPU compositor (`translate3d`) without dirtying layout.
   * @param {ReturnType<typeof ensureTipState>} st
   * @param {number} clientX
   * @param {number} clientY
   */
  const placeTip = (st, clientX, clientY) => {
    const r = st.vpRect;
    const x = Math.min(Math.max(8, clientX - r.left + 12), Math.max(8, r.width - st.tipW - 12));
    const y = Math.min(Math.max(8, clientY - r.top + 12), Math.max(8, r.height - st.tipH - 12));
    if (tooltipEl.style !== undefined) {
      tooltipEl.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
    }
  };

  /** @param {MouseEvent} e @param {string} title @param {string} sub */
  const showTip = (e, title, sub) => {
    const st = ensureTipState();
    const nextKey = `${title}\0${sub}`;
    const mounted = st.headEl.parentNode === tooltipEl && st.subEl.parentNode === tooltipEl;
    const wasHidden = tooltipEl.hidden;
    if (!mounted) {
      tooltipEl.replaceChildren(st.headEl, st.subEl);
    }
    if (!mounted || wasHidden || st.lastKey !== nextKey) {
      if (st.lastKey !== nextKey || !mounted) {
        st.headEl.textContent = visible(title);
        st.subEl.textContent = visible(sub);
        st.lastKey = nextKey;
      }
      tooltipEl.hidden = false;
      const nowMs = Date.now();
      if (!mounted || nowMs - st.vpAt > 250) {
        const vr =
          typeof viewportEl.getBoundingClientRect === "function"
            ? viewportEl.getBoundingClientRect()
            : { left: 0, top: 0, width: 1200, height: 600 };
        st.vpRect = {
          left: vr.left ?? 0,
          top: vr.top ?? 0,
          width: vr.width || 1200,
          height: vr.height || 600,
        };
        st.vpAt = nowMs;
      }
      let sz = st.sizeCache.get(nextKey);
      if (sz === undefined) {
        sz = { w: tooltipEl.offsetWidth || 200, h: tooltipEl.offsetHeight || 48 };
        if (st.sizeCache.size >= 64) st.sizeCache.clear();
        st.sizeCache.set(nextKey, sz);
      }
      st.tipW = sz.w;
      st.tipH = sz.h;
      placeTip(st, e.clientX, e.clientY);
      return;
    }
    st.pendingX = e.clientX;
    st.pendingY = e.clientY;
    if (typeof requestAnimationFrame !== "function") {
      placeTip(st, st.pendingX, st.pendingY);
      return;
    }
    if (st.rafId === 0) {
      st.rafId = requestAnimationFrame(() => {
        st.rafId = 0;
        if (!tooltipEl.hidden) placeTip(st, st.pendingX, st.pendingY);
      });
    }
  };

  /**
   * Builds and mounts the live Territory SVG + MiniMap, with zero-allocation in-place transform
   * updates during active node/group dragging.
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
      class: live().showRules && !isPerm ? "t-svg" : "t-svg t-rules-hidden",
      role: "img",
      "aria-label": isPerm ? "batolin permission lens canvas" : "batolin board canvas",
      ...(!isPerm && lay.restSummary !== "" ? { "data-rest-summary": lay.restSummary } : {}),
    });

    /** @type {Map<string, { el: SVGElement, x: number, y: number }>} */
    const nodeGroupRefs = new Map();
    /** @type {Map<string, { el: SVGElement, x: number, y: number }>} */
    const rescueBadgeRefs = new Map();
    /** @type {Map<string, { el: SVGElement, x: number, y: number }>} */
    const poolGroupRefs = new Map();
    /** @type {Map<string, { el: SVGElement, x: number, y: number }>} */
    const srcGroupRefs = new Map();
    /** @type {{ el: SVGElement | null, x: number, y: number }} */
    const opGroupRef = { el: null, x: lay.operator.x, y: lay.operator.y };
    /** @type {Map<string, { el: SVGElement, x: number, y: number }>} */
    const fopGroupRefs = new Map();
    /** @type {Map<string, { el: SVGElement, x: number, y: number }>} */
    const noSeatCardRefs = new Map();
    /** @type {SVGElement | null} */
    let srcHeadEl = null;
    /**
     * @type {Map<string, {
     *   el: SVGElement,
     *   x: number,
     *   y: number,
     *   w: number,
     *   h: number,
     *   dw: number,
     *   dh: number,
     *   rectEl: SVGElement,
     *   hatchEl: SVGElement | null,
     *   barEl: SVGElement,
     *   headRightG: SVGElement,
     *   tickTR: SVGElement,
     *   tickBL: SVGElement,
     *   tickBR: SVGElement,
     * }>}
     */
    const enclGroupRefs = new Map();
    /** @type {Map<string, { el: SVGElement, d: string }>} */
    const busPathRefs = new Map();
    /** @type {{ el: SVGElement | null, d: string }} */
    const opLinkRef = { el: null, d: lay.operator.linkPath ?? "" };
    /**
     * @type {Map<string, {
     *   groupEl: SVGElement,
     *   lineEl: SVGElement,
     *   hitEl: SVGElement,
     *   pipEl: SVGElement | null,
     *   seatA: string,
     *   seatB: string,
     *   baseMx: number,
     *   baseMy: number,
     *   d: string,
     * }>}
     */
    const boardEdgeRefs = new Map();
    /**
     * @type {{
     *   toName: string,
     *   idx: number,
     *   edgeEl: SVGElement,
     *   badgeG: SVGElement,
     *   baseMx: number,
     *   baseMy: number,
     *   lastD: string,
     * }[]}
     */
    const permEdgeRefs = [];
    /** @type {{ boxEl: SVGElement, handleEls: SVGElement[] } | null} */
    let selGroupRef = null;
    /** @type {SVGElement[]} */
    const guideLineEls = [];

    /**
     * Updates `<g transform>` and connected `<path d>` attributes in place during `pointermove`
     * without allocating or destroying any SVG DOM nodes.
     * @param {{ x1: number, y1: number, x2: number, y2: number }[]} guides
     */
    const applyLiveDragFrame = (guides) => {
      const nextLay = computeLayout();

      /** @param {SVGElement} el @param {number} dx @param {number} dy */
      const setTranslate = (el, dx, dy) => {
        if (dx === 0 && dy === 0) el.removeAttribute("transform");
        else el.setAttribute("transform", `translate(${dx} ${dy})`);
      };

      for (const n of nextLay.nodes) {
        const ref = nodeGroupRefs.get(n.name);
        if (ref !== undefined) setTranslate(ref.el, n.x - ref.x, n.y - ref.y);
        const rRef = rescueBadgeRefs.get(n.name);
        if (rRef !== undefined) setTranslate(rRef.el, n.x - rRef.x, n.y - rRef.y);
      }
      for (const p of nextLay.pools) {
        const ref = poolGroupRefs.get(`pool:${p.key}`);
        if (ref !== undefined) setTranslate(ref.el, p.x - ref.x, p.y - ref.y);
      }
      for (const s of nextLay.sources) {
        const ref = srcGroupRefs.get(`src:${s.name}`);
        if (ref !== undefined) setTranslate(ref.el, s.x - ref.x, s.y - ref.y);
      }
      if (srcHeadEl !== null && nextLay.sources.length > 0) {
        const minSrcX = Math.min(...nextLay.sources.map((s) => s.x));
        const minSrcY = Math.min(...nextLay.sources.map((s) => s.y));
        srcHeadEl.setAttribute("x", String(minSrcX + 4));
        srcHeadEl.setAttribute("y", String(Math.max(12, minSrcY - 8)));
      }
      if (opGroupRef.el !== null) {
        setTranslate(
          opGroupRef.el,
          nextLay.operator.x - opGroupRef.x,
          nextLay.operator.y - opGroupRef.y,
        );
      }
      for (const fop of nextLay.foreignOperators ?? []) {
        const ref = fopGroupRefs.get(fop.user);
        if (ref !== undefined) {
          setTranslate(ref.el, fop.x - ref.x, fop.y - ref.y);
        }
      }
      for (const nsc of nextLay.noSeatCards ?? []) {
        const ref = noSeatCardRefs.get(nsc.user);
        if (ref !== undefined) {
          setTranslate(ref.el, nsc.x - ref.x, nsc.y - ref.y);
        }
      }
      for (const enc of nextLay.enclosures) {
        const ref = enclGroupRefs.get(enc.key);
        if (ref === undefined) continue;
        setTranslate(ref.el, enc.x - ref.x, enc.y - ref.y);
        const dw = enc.w - ref.w;
        const dh = enc.h - ref.h;
        if (dw !== ref.dw || dh !== ref.dh) {
          ref.dw = dw;
          ref.dh = dh;
          ref.rectEl.setAttribute("width", String(enc.w));
          ref.rectEl.setAttribute("height", String(enc.h));
          ref.hatchEl?.setAttribute("width", String(enc.w));
          ref.hatchEl?.setAttribute("height", String(enc.h));
          ref.barEl.setAttribute("width", String(enc.w - 20));
          setTranslate(ref.headRightG, dw, 0);
          setTranslate(ref.tickTR, dw, 0);
          setTranslate(ref.tickBL, 0, dh);
          setTranslate(ref.tickBR, dw, dh);
        }
      }

      for (const b of nextLay.busPaths) {
        const ref = busPathRefs.get(b.key);
        if (ref !== undefined && ref.d !== b.d) {
          ref.d = b.d;
          ref.el.setAttribute("d", b.d);
        }
      }
      if (!isPerm) {
        const nextOpD = nextLay.operator.linkPath ?? "";
        if (opLinkRef.el !== null && opLinkRef.d !== nextOpD) {
          opLinkRef.d = nextOpD;
          if (nextOpD === "") opLinkRef.el.setAttribute("hidden", "");
          else {
            opLinkRef.el.removeAttribute("hidden");
            opLinkRef.el.setAttribute("d", nextOpD);
          }
        }
        for (const be of nextLay.boardEdges) {
          const ref = boardEdgeRefs.get(be.id);
          if (ref === undefined) continue;
          if (ref.d !== be.d) {
            ref.d = be.d;
            ref.lineEl.setAttribute("d", be.d);
            ref.hitEl.setAttribute("d", be.d);
          }
          if (ref.pipEl !== null) {
            setTranslate(ref.pipEl, be.mx - ref.baseMx, be.my - ref.baseMy);
          }
        }
      } else if (permEdgeRefs.length > 0) {
        const permKey = live().permActor;
        const fromBox =
          nextLay.anchors.get(permKey) ??
          nextLay.enclosures.find((e) => e.key === permKey) ??
          nextLay.pools.find((p) => `pool:${p.key}` === permKey);
        if (fromBox !== undefined) {
          const fcx = fromBox.x + fromBox.w / 2;
          const fcy = fromBox.y + fromBox.h / 2;
          for (const pr of permEdgeRefs) {
            const toBox = nextLay.anchors.get(pr.toName);
            if (toBox === undefined || toBox === fromBox) continue;
            const tcx = toBox.x + toBox.w / 2;
            const tcy = toBox.y + toBox.h / 2;
            const dx = tcx - fcx;
            const dy = tcy - fcy;
            const horiz = Math.abs(dx) >= Math.abs(dy);
            const sx = horiz ? (dx >= 0 ? fromBox.x + fromBox.w : fromBox.x) : fcx;
            const sy = horiz ? fcy : dy >= 0 ? fromBox.y + fromBox.h : fromBox.y;
            const ex = horiz ? (dx >= 0 ? toBox.x : toBox.x + toBox.w) : tcx;
            const ey = horiz ? tcy : dy >= 0 ? toBox.y : toBox.y + toBox.h;
            const bend = (pr.idx % 2 === 0 ? -1 : 1) * 22;
            const cx = Math.round((sx + ex) / 2 + (horiz ? 0 : bend));
            const cy = Math.round((sy + ey) / 2 + (horiz ? bend : 0));
            const d = `M ${Math.round(sx)} ${Math.round(sy)} Q ${cx} ${cy} ${Math.round(ex)} ${Math.round(ey)}`;
            if (pr.lastD !== d) {
              pr.lastD = d;
              pr.edgeEl.setAttribute("d", d);
            }
            const tPos = horiz ? 0.44 + (pr.idx % 3) * 0.13 : 0.48;
            const invT = 1 - tPos;
            const mx = Math.round(invT * invT * sx + 2 * invT * tPos * cx + tPos * tPos * ex);
            const my = Math.round(invT * invT * sy + 2 * invT * tPos * cy + tPos * tPos * ey);
            setTranslate(pr.badgeG, mx - pr.baseMx, my - pr.baseMy);
          }
        }
      }

      if (selGroupRef !== null && !isPerm && live().selectedNodes.size > 0) {
        let minX = Number.POSITIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        const sel = live().selectedNodes;
        for (const n of nextLay.nodes) {
          if (!sel.has(n.name)) continue;
          minX = Math.min(minX, n.x);
          minY = Math.min(minY, n.y);
          maxX = Math.max(maxX, n.x + n.w);
          maxY = Math.max(maxY, n.y + n.h);
        }
        for (const s of nextLay.sources) {
          if (!sel.has(`src:${s.name}`)) continue;
          minX = Math.min(minX, s.x);
          minY = Math.min(minY, s.y);
          maxX = Math.max(maxX, s.x + s.w);
          maxY = Math.max(maxY, s.y + s.h);
        }
        for (const p of nextLay.pools) {
          if (!sel.has(`pool:${p.key}`)) continue;
          minX = Math.min(minX, p.x);
          minY = Math.min(minY, p.y);
          maxX = Math.max(maxX, p.x + p.w);
          maxY = Math.max(maxY, p.y + p.h);
        }
        if (sel.has("op:you")) {
          minX = Math.min(minX, nextLay.operator.x);
          minY = Math.min(minY, nextLay.operator.y);
          maxX = Math.max(maxX, nextLay.operator.x + nextLay.operator.w);
          maxY = Math.max(maxY, nextLay.operator.y + nextLay.operator.h);
        }
        for (const fop of nextLay.foreignOperators ?? []) {
          if (!sel.has(`fop:${fop.user}`)) continue;
          minX = Math.min(minX, fop.x);
          minY = Math.min(minY, fop.y);
          maxX = Math.max(maxX, fop.x + fop.w);
          maxY = Math.max(maxY, fop.y + fop.h);
        }
        if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
          const pad = 10;
          const bx = minX - pad;
          const by = minY - pad;
          const bw = maxX - minX + pad * 2;
          const bh = maxY - minY + pad * 2;
          selGroupRef.boxEl.setAttribute("x", String(bx));
          selGroupRef.boxEl.setAttribute("y", String(by));
          selGroupRef.boxEl.setAttribute("width", String(bw));
          selGroupRef.boxEl.setAttribute("height", String(bh));
          const pts = [
            [bx - 3, by - 3],
            [bx + bw - 3, by - 3],
            [bx - 3, by + bh - 3],
            [bx + bw - 3, by + bh - 3],
          ];
          for (let hi = 0; hi < pts.length; hi++) {
            const hEl = selGroupRef.handleEls[hi];
            const pt = pts[hi];
            if (hEl !== undefined && pt !== undefined) {
              hEl.setAttribute("x", String(pt[0]));
              hEl.setAttribute("y", String(pt[1]));
            }
          }
        }
      }

      for (let gi = 0; gi < guideLineEls.length; gi++) {
        const gEl = guideLineEls[gi];
        const gl = guides[gi];
        if (gEl === undefined) continue;
        if (gl === undefined) {
          gEl.setAttribute("hidden", "");
        } else {
          gEl.removeAttribute("hidden");
          gEl.setAttribute("x1", String(gl.x1));
          gEl.setAttribute("y1", String(gl.y1));
          gEl.setAttribute("x2", String(gl.x2));
          gEl.setAttribute("y2", String(gl.y2));
        }
      }
    };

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
          target.closest(".t-port, .t-vis-btn, .t-cond-pill, .t-encl-add") !== null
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
        const { scaleX, scaleY } = getSvgScale();
        const curSel = live().selectedNodes;
        const keys =
          cfg.multiSelectable && curSel.has(cfg.offsetKey) && curSel.size > 1
            ? [...curSel]
            : [cfg.offsetKey];
        const starts = keys.map((k) => {
          const prev = live().nodeOffsets.get(k);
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
        const dragFocus =
          cfg.seatName ??
          (lay.nodes.some((nd) => nd.name === cfg.offsetKey) ? cfg.offsetKey : null);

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
            if (dragFocus !== null) setHoverSeatFocus(dragFocus);
            live().onInteractionChange(true);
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
            live().nodeOffsets.set(st.key, {
              dx: Math.round(st.dx + ddx),
              dy: Math.round(st.dy + ddy),
            });
          }
          pendingGuides = guides;
          live().resetPosBtn.hidden = false;

          if (typeof requestAnimationFrame !== "function") {
            applyLiveDragFrame(pendingGuides);
          } else if (rafId === 0) {
            rafId = requestAnimationFrame(() => {
              rafId = 0;
              applyLiveDragFrame(pendingGuides);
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
          hideTip();
          if (dragged) {
            live().onInteractionChange(false);
            const finalLay = mountLiveSvg([]);
            TERRITORY_RENDER_CACHE.set(graphHost, {
              sig: buildCanvasSig(live()),
              lay: finalLay,
              ctxRef,
            });
            live().onOffsetsChanged(finalLay);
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

    /** @param {string} id @param {string} fill @param {number} [sz] */
    const mkArrow = (id, fill, sz = 5.5) => {
      const m = svgEl(doc, "marker", {
        id,
        viewBox: "0 0 8 8",
        refX: 6.5,
        refY: 4,
        markerWidth: sz,
        markerHeight: sz,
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
    mkArrow("arr-oneway", "#0284c7", 6.2);
    mkArrow("arr-oneway-gold", "#d99316", 6.2);

    const mkBothDot = svgEl(doc, "marker", {
      id: "mk-both-dot",
      viewBox: "0 0 8 8",
      refX: 4,
      refY: 4,
      markerWidth: 4.4,
      markerHeight: 4.4,
      orient: "auto",
    });
    mkBothDot.append(
      svgEl(doc, "circle", { cx: 4, cy: 4, r: 2, fill: "#64748b", "fill-opacity": "0.75" }),
    );
    defs.append(mkBothDot);

    /** @param {string} id @param {string} stroke */
    const mkPassiveRing = (id, stroke) => {
      const m = svgEl(doc, "marker", {
        id,
        viewBox: "0 0 8 8",
        refX: 4,
        refY: 4,
        markerWidth: 5.4,
        markerHeight: 5.4,
        orient: "auto",
      });
      m.append(
        svgEl(doc, "circle", {
          cx: 4,
          cy: 4,
          r: 2.5,
          fill: "#ffffff",
          stroke,
          "stroke-width": 1.45,
        }),
      );
      defs.append(m);
    };
    mkPassiveRing("mk-passive-ring", "#0284c7");
    mkPassiveRing("mk-passive-gold", "#d99316");

    const mkRefused = svgEl(doc, "marker", {
      id: "mk-refused",
      viewBox: "0 0 8 8",
      refX: 4,
      refY: 4,
      markerWidth: 5.6,
      markerHeight: 5.6,
      orient: "auto",
    });
    mkRefused.append(
      svgEl(doc, "path", {
        d: "M 1.8 1.8 L 6.2 6.2 M 6.2 1.8 L 1.8 6.2",
        fill: "none",
        stroke: "#dc2626",
        "stroke-width": 1.65,
        "stroke-linecap": "round",
      }),
    );
    defs.append(mkRefused);
    svg.append(defs);

    // 1. Cross-User Territories (only draw legacy outer boxes when frameless medallions are absent)
    if ((lay.foreignOperators?.length ?? 0) === 0) {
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
        lbl.textContent = visible(
          z.isForeign
            ? z.user === "unknown"
              ? "Owner unknown"
              : `@${z.user}`
            : `${z.user} · local`,
        );
        g.append(lbl);

        if (z.isForeign && z.user !== "unknown") {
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
          bt.textContent = isTrans ? "transparent" : "§6.2 private";
          btn.append(bt);
          const visTipHead = isTrans ? `Transparent · @${z.user}` : `§6.2 private · @${z.user}`;
          const visTipSub = isTrans
            ? "Showing explicitly shared device groups and active steps (credentials/accounts stay private). Click to return to private view."
            : "Private by default: hides remote device names and private accounts, showing only open seat state.";
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            hideTip();
            live().onToggleCollabVis(z.user);
          });
          btn.addEventListener("mouseenter", (e) => showTip(e, visTipHead, visTipSub));
          btn.addEventListener("mousemove", (e) => showTip(e, visTipHead, visTipSub));
          btn.addEventListener("mouseleave", hideTip);
          g.append(btn);
        }
        svg.append(g);
      }
    }

    // 2. Spatial Cross-User Dividers (2-person vertical split or 3+ person radial rays)
    if (Array.isArray(lay.dividerRays) && lay.dividerRays.length > 0) {
      const dg = svgEl(doc, "g", { class: "t-trust-axis is-y-split" });
      for (const ray of lay.dividerRays) {
        const dStr = `M ${ray.x1} ${ray.y1} L ${ray.x2} ${ray.y2}`;
        dg.append(svgEl(doc, "path", { d: dStr, class: "t-membrane-line" }));
      }
      const firstRay = lay.dividerRays[0];
      if (firstRay !== undefined) {
        dg.append(
          svgEl(doc, "circle", {
            cx: firstRay.x1,
            cy: firstRay.y1,
            r: 3.5,
            class: "t-membrane-hub",
          }),
        );
      }
      svg.append(dg);
    } else if (lay.divider !== null) {
      const { x: dx, y1, y2 } = lay.divider;
      const lineD = `M ${dx} ${y1} L ${dx} ${y2}`;
      const dg = svgEl(doc, "g", { class: "t-trust-axis" });
      dg.append(svgEl(doc, "path", { d: lineD, class: "t-membrane-line" }));
      svg.append(dg);
    }

    // 2b. Foreign Collaborator Person Medallions (draggable, paired with `YOU` across spatial territories)
    for (const fop of lay.foreignOperators ?? []) {
      const fopKey = `fop:${fop.user}`;
      const isUnknown = fop.user === "unknown";
      const isMulti = ctx.selectedNodes.has(fopKey);
      const fog = svgEl(doc, "g", {
        class: `t-foreign-operator${isUnknown ? " is-unknown" : ""}${isMulti ? " is-multi-selected" : ""}`,
        "data-foreign-operator": fop.user,
        "data-drag-key": fopKey,
      });
      fog.append(
        svgEl(doc, "circle", { cx: fop.cx, cy: fop.cy, r: fop.r + 5, class: "t-fop-halo" }),
        svgEl(doc, "circle", { cx: fop.cx, cy: fop.cy, r: fop.r - 1, class: "t-fop-core" }),
      );
      appendSvgIcon(
        doc,
        fog,
        isUnknown ? "question" : "person",
        fop.cx - 7,
        fop.cy - 12,
        14,
        "t-fop-ic",
      );
      const ft = svgEl(doc, "text", {
        x: fop.cx,
        y: fop.cy + 13,
        "text-anchor": "middle",
        class: "t-fop-label",
      });
      ft.textContent = visible(isUnknown ? "UNKNOWN" : clip(fop.label.toUpperCase(), 7));
      const fPerson = svgEl(doc, "text", {
        x: fop.cx,
        y: fop.cy + fop.r + 16,
        "text-anchor": "middle",
        class: "t-fop-person",
      });
      fPerson.textContent = visible(
        isUnknown ? "Owner unknown" : clip(fop.displayName || fop.label, 24),
      );
      const fPrivacy = svgEl(doc, "text", {
        x: fop.cx,
        y: fop.cy + fop.r + 29,
        "text-anchor": "middle",
        class: "t-fop-privacy",
      });
      fPrivacy.textContent =
        fop.role === "owner"
          ? "line owner · their computers are not shown to you"
          : (fop.privacyNote ??
            (isUnknown
              ? "owner unknown · off this computer"
              : "their computers are not shown to you"));
      fog.append(ft, fPerson, fPrivacy);
      bindDraggable(fog, {
        offsetKey: fopKey,
        multiSelectable: true,
        leadBox: fop,
        onClick: (upEv) => {
          hideTip();
          if (upEv.shiftKey) live().onToggleNodeSelect(fopKey);
        },
      });
      const fTipHead = isUnknown ? "Owner unknown" : visible(fop.displayName || fop.label);
      const fTipSub = isUnknown
        ? "Off-computer seat with unknown owner · treated as another person's · drag to move"
        : fop.role === "owner"
          ? "Line owner · their computers are not shown to you · drag to move"
          : "Takes part on this line · their computers are not shown to you · drag to move";
      fog.addEventListener("mouseenter", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        showTip(e, fTipHead, fTipSub);
      });
      fog.addEventListener("mousemove", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        showTip(e, fTipHead, fTipSub);
      });
      fog.addEventListener("mouseleave", hideTip);
      fopGroupRefs.set(fop.user, { el: fog, x: fop.x, y: fop.y });
      svg.append(fog);
    }

    // 2c. Collaborators taking part with no seats on board yet (#705)
    for (const nsc of lay.noSeatCards ?? []) {
      const nscKey = `noseat:${nsc.user}`;
      const isMulti = ctx.selectedNodes.has(nscKey);
      const cg = svgEl(doc, "g", {
        class: `t-no-seat-card${isMulti ? " is-multi-selected" : ""}`,
        "data-no-seat-user": nsc.user,
        "data-drag-key": nscKey,
      });
      cg.append(
        svgEl(doc, "rect", {
          x: nsc.x,
          y: nsc.y,
          width: nsc.w,
          height: nsc.h,
          rx: 12,
          class: "t-no-seat-box",
        }),
      );
      const tStatus = svgEl(doc, "text", {
        x: nsc.x + nsc.w / 2,
        y: nsc.y + (nsc.prefix !== "" ? 23 : 30),
        "text-anchor": "middle",
        class: "t-no-seat-status",
      });
      tStatus.textContent = nsc.statusLine;
      const tNext = svgEl(doc, "text", {
        x: nsc.x + nsc.w / 2,
        y: nsc.y + (nsc.prefix !== "" ? 39 : 48),
        "text-anchor": "middle",
        class: "t-no-seat-sub",
      });
      tNext.textContent = nsc.nextStepLine;
      cg.append(tStatus, tNext);
      if (nsc.prefix !== "") {
        const tPrefLbl = svgEl(doc, "text", {
          x: nsc.x + 14,
          y: nsc.y + 59,
          class: "t-no-seat-prefix-lbl",
        });
        tPrefLbl.textContent = "Seat prefix";
        const tPrefVal = svgEl(doc, "text", {
          x: nsc.x + nsc.w - 14,
          y: nsc.y + 59,
          "text-anchor": "end",
          class: "t-no-seat-prefix-val",
        });
        tPrefVal.textContent = visible(clip(`${nsc.prefix}*`, 18));
        cg.append(tPrefLbl, tPrefVal);
      }
      bindDraggable(cg, {
        offsetKey: nscKey,
        multiSelectable: true,
        leadBox: nsc,
        onClick: (upEv) => {
          hideTip();
          if (upEv.shiftKey) live().onToggleNodeSelect(nscKey);
        },
      });
      noSeatCardRefs.set(nsc.user, { el: cg, x: nsc.x, y: nsc.y });
      svg.append(cg);
    }

    // 3. Hardware Enclosures (Draggable translucent hardware bays)
    for (const enc of lay.enclosures) {
      const isEncActor = isPerm && ctx.permActor === enc.key;
      const eg = svgEl(doc, "g", {
        class: `t-encl-group${isEncActor ? " perm-actor" : ""}`,
        "data-encl": enc.name,
      });
      const cls = `t-encl${enc.local ? " is-local" : ""}${enc.asleep ? " is-asleep" : ""}`;
      const rectEl = svgEl(doc, "rect", {
        x: enc.x,
        y: enc.y,
        width: enc.w,
        height: enc.h,
        rx: 10,
        class: cls,
      });
      eg.append(rectEl);
      /** @type {SVGElement | null} */
      let hatchEl = null;
      if (enc.asleep) {
        hatchEl = svgEl(doc, "rect", {
          x: enc.x,
          y: enc.y,
          width: enc.w,
          height: enc.h,
          rx: 10,
          fill: "url(#bat-hatch)",
        });
        eg.append(hatchEl);
      }
      const barEl = svgEl(doc, "rect", {
        x: enc.x + 10,
        y: enc.y,
        width: enc.w - 20,
        height: 2.5,
        rx: 1.5,
        class: `t-encl-bar${enc.local ? " is-local" : ""}${enc.asleep ? " is-asleep" : ""}`,
      });
      eg.append(barEl);
      /** @param {number} cx @param {number} cy */
      const mkTick = (cx, cy) => {
        const tg = svgEl(doc, "g", {});
        tg.append(
          svgEl(doc, "line", { x1: cx - 3, y1: cy, x2: cx + 3, y2: cy, class: "t-encl-tick" }),
          svgEl(doc, "line", { x1: cx, y1: cy - 3, x2: cx, y2: cy + 3, class: "t-encl-tick" }),
        );
        return tg;
      };
      const tickTL = mkTick(enc.x, enc.y);
      const tickTR = mkTick(enc.x + enc.w, enc.y);
      const tickBL = mkTick(enc.x, enc.y + enc.h);
      const tickBR = mkTick(enc.x + enc.w, enc.y + enc.h);
      eg.append(tickTL, tickTR, tickBL, tickBR);

      const headLeftG = svgEl(doc, "g", {});
      appendSvgIcon(
        doc,
        headLeftG,
        deviceIconName(enc.name),
        enc.x + 11,
        enc.y + 10,
        12,
        "t-encl-ic",
      );
      const dn = svgEl(doc, "text", { x: enc.x + 27, y: enc.y + 20, class: "t-encl-name" });
      const rawShownName = clip(enc.name, 18);
      dn.textContent = visible(rawShownName);
      headLeftG.append(dn);
      eg.append(headLeftG);

      const headRightG = svgEl(doc, "g", {});
      const wcPrefixes = enc.isForeign
        ? null
        : ctx.wildcardDevices instanceof Map
          ? (ctx.wildcardDevices.get(enc.name) ?? null)
          : ctx.wildcardDevices?.has(enc.name) === true
            ? []
            : null;
      const hasWildcard = wcPrefixes !== null;
      if (hasWildcard) eg.setAttribute("data-has-wildcard", "true");
      const canSpawnHere =
        typeof ctx.onAddAgent === "function" && !enc.asleep && (enc.local || hasWildcard);

      const baseTag = enc.asleep ? "SLEEP" : enc.local ? "LOCAL" : "RELAY";
      const wcTip = wcPrefixes !== null ? visible(formatWildcardTagTitle(wcPrefixes)) : null;
      const tag = svgEl(doc, "text", {
        x: enc.x + enc.w - (canSpawnHere ? 32 : 11),
        y: enc.y + 20,
        "text-anchor": "end",
        class: `t-encl-tag${enc.local ? "" : " remote"}${hasWildcard ? " has-wildcard" : ""}`,
        ...(wcTip !== null ? { title: wcTip } : {}),
      });
      tag.textContent = hasWildcard ? `${baseTag} · *` : baseTag;

      // Local one-click fold chip right inside the device enclosure header for expanded pool(s).
      // Bounded against `.t-encl-name` so multiple pools or narrow single-column enclosures never overlap.
      const expList = (enc.expandedPools ?? []).filter((p) => p !== undefined);
      if (expList.length > 0) {
        const foldRightX =
          enc.x +
          enc.w -
          (canSpawnHere ? 32 : 11) -
          (hasWildcard ? baseTag.length * 6.5 + 24 : baseTag.length * 6.5 + 10);
        const fullNameRight = enc.x + 27 + Math.ceil(rawShownName.length * 7) + 8;
        const minNameRight = enc.x + 27 + Math.ceil(Math.min(rawShownName.length, 4) * 7) + 8;
        /** @param {string} text */
        const measureChipW = (text) => Math.max(48, Math.round(text.length * 5.8 + 22));

        let lbl = "Fold";
        if (expList.length === 1 && expList[0] !== undefined) {
          const cand = `Fold ${clip(expList[0].prefix, 10)}`;
          if (foldRightX - measureChipW(cand) >= fullNameRight) {
            lbl = cand;
          }
        } else {
          const cand = `Fold (${expList.length})`;
          if (foldRightX - measureChipW(cand) >= minNameRight) {
            lbl = cand;
          }
        }

        const chipW = measureChipW(lbl);
        const chipX = Math.round(foldRightX - chipW);
        if (chipX >= minNameRight) {
          if (chipX < fullNameRight) {
            const maxChars = Math.max(4, Math.floor((chipX - 8 - (enc.x + 27)) / 7));
            dn.textContent = visible(clip(enc.name, maxChars));
          }
          const chipY = enc.y + 7;
          const singlePool = expList.length === 1 ? expList[0] : undefined;
          const foldKeys = expList.map((ep) => ep.key);
          const totalCount = expList.reduce((acc, ep) => acc + ep.count, 0);
          const tipHead =
            singlePool !== undefined
              ? `Fold ${singlePool.prefix}`
              : `Fold ${expList.length} groups`;
          const tipSub =
            singlePool !== undefined
              ? `Collapse ${singlePool.count} seats back into one group card`
              : `Collapse ${totalCount} seats across ${expList.length} groups (${expList.map((ep) => ep.prefix).join(", ")})`;
          const ariaLbl =
            singlePool !== undefined
              ? `Fold ${singlePool.prefix} (${singlePool.count} seats) back into group`
              : `Fold ${expList.length} expanded groups (${totalCount} seats) on ${enc.name}`;

          const fg = svgEl(doc, "g", {
            class: "t-encl-fold-btn",
            role: "button",
            tabindex: "0",
            "data-fold-pool": singlePool !== undefined ? singlePool.key : "all-encl",
            "aria-label": ariaLbl,
          });
          fg.append(
            svgEl(doc, "rect", {
              x: chipX,
              y: chipY,
              width: chipW,
              height: 18,
              rx: 9,
              class: "t-encl-fold-bg",
            }),
          );
          const ft = svgEl(doc, "text", {
            x: chipX + 8,
            y: chipY + 12.2,
            class: "t-encl-fold-txt",
          });
          ft.textContent = visible(lbl);
          fg.append(ft);
          appendSvgIcon(
            doc,
            fg,
            "chevron-up",
            chipX + chipW - 15,
            chipY + 3.5,
            11,
            "t-encl-fold-ic",
          );
          const triggerFold = () => {
            hideTip();
            const handlers = live();
            if (foldKeys.length === 1 && foldKeys[0] !== undefined) {
              handlers.onTogglePool(foldKeys[0]);
            } else if (typeof handlers.onFoldPools === "function") {
              handlers.onFoldPools(foldKeys);
            } else {
              for (const k of foldKeys) handlers.onTogglePool(k);
            }
          };
          fg.addEventListener("pointerdown", (ev) => ev.stopPropagation());
          fg.addEventListener("click", (ev) => {
            ev.stopPropagation();
            triggerFold();
          });
          fg.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter" || ev.key === " ") {
              ev.preventDefault();
              ev.stopPropagation();
              triggerFold();
            }
          });
          fg.addEventListener("mouseenter", (ev) => {
            ev.stopPropagation();
            showTip(ev, tipHead, tipSub);
          });
          fg.addEventListener("mousemove", (ev) => {
            ev.stopPropagation();
            showTip(ev, tipHead, tipSub);
          });
          fg.addEventListener("mouseleave", hideTip);
          headRightG.append(fg);
        }
      }
      if (wcTip !== null) {
        const tagGroup = svgEl(doc, "g", { class: "t-encl-wc-tip" });
        const say = svgEl(doc, "title", {});
        say.textContent = wcTip;
        tagGroup.append(say, tag);
        tagGroup.addEventListener("mouseenter", (ev) => showTip(ev, enc.name, wcTip));
        tagGroup.addEventListener("mousemove", (ev) => showTip(ev, enc.name, wcTip));
        tagGroup.addEventListener("mouseleave", hideTip);
        headRightG.append(tagGroup);
      } else {
        headRightG.append(tag);
      }

      if (canSpawnHere) {
        const addG = svgEl(doc, "g", {
          class: "t-encl-add",
          role: "button",
          tabindex: "0",
          "aria-label": `New agent on ${enc.name}`,
        });
        const ax = enc.x + enc.w - 18;
        const ay = enc.y + 16;
        addG.append(
          svgEl(doc, "circle", { cx: ax, cy: ay, r: 8 }),
          svgEl(doc, "path", { d: `M${ax - 3.2} ${ay}h6.4M${ax} ${ay - 3.2}v6.4` }),
        );
        const addTipHead = `New agent on ${enc.name}`;
        const addTipSub = "Create a seat from a 0031 wildcard prefix";
        addG.addEventListener("pointerdown", (ev) => ev.stopPropagation());
        addG.addEventListener("click", (ev) => {
          ev.stopPropagation();
          live().onAddAgent?.({ device: enc.name, remote: !enc.local });
        });
        addG.addEventListener("mouseenter", (ev) => showTip(ev, addTipHead, addTipSub));
        addG.addEventListener("mousemove", (ev) => showTip(ev, addTipHead, addTipSub));
        addG.addEventListener("mouseleave", hideTip);
        headRightG.append(addG);
      }
      eg.append(headRightG);

      bindDraggable(eg, {
        offsetKey: enc.key,
        multiSelectable: false,
        leadBox: enc,
        onClick: () => {
          if (!isPerm) return;
          const members = [
            ...enc.seats.map((s) => s.name),
            ...enc.pools.flatMap((pl) => pl.seats.map((s) => String(s["seat"]))),
          ];
          if (members.length > 0) live().onSelectPermGroup?.(enc.key, members);
        },
      });
      enclGroupRefs.set(enc.key, {
        el: eg,
        x: enc.x,
        y: enc.y,
        w: enc.w,
        h: enc.h,
        dw: 0,
        dh: 0,
        rectEl,
        hatchEl,
        barEl,
        headRightG,
        tickTR,
        tickBL,
        tickBR,
      });
      svg.append(eg);
    }

    // 3b. Serene Empty-Line Canvas Card (when a line has 0 seats and 0 collaborator cards)
    if (lay.nodes.length === 0 && (lay.noSeatCards?.length ?? 0) === 0) {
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
      appendSvgIcon(doc, eg, "folder-plus", ex + ew / 2 - 11, ey + 20, 22, "t-empty-ic");
      const et = svgEl(doc, "text", {
        x: ex + ew / 2,
        y: ey + 58,
        "text-anchor": "middle",
        class: "t-empty-proj-title",
      });
      et.textContent = "No seats on this line yet";
      const es = svgEl(doc, "text", {
        x: ex + ew / 2,
        y: ey + 77,
        "text-anchor": "middle",
        class: "t-empty-hint",
      });
      es.textContent = "Add a seat or import an existing session";
      eg.append(et, es);

      if (typeof ctx.onImportSeats === "function") {
        const b2 = svgEl(doc, "g", { class: "c-isl-quick t-empty-btn is-alt" });
        b2.append(svgEl(doc, "rect", { x: ex + 104, y: ey + 92, width: 132, height: 26, rx: 8 }));
        const t2 = svgEl(doc, "text", { x: ex + 170, y: ey + 109, "text-anchor": "middle" });
        t2.textContent = "Import seats";
        b2.append(t2);
        b2.addEventListener("pointerdown", (ev) => ev.stopPropagation());
        b2.addEventListener("click", (ev) => {
          ev.stopPropagation();
          live().onImportSeats?.();
        });
        eg.append(b2);
      }
      svg.append(eg);
    }

    // 4. Structural Bus Trunks + Operator Link (seat-to-seat pairs live in the unified single-edge layer below)
    const rulesLayer = svgEl(doc, "g", { class: "t-layer-rules" });
    for (const b of lay.busPaths) {
      const bEl = svgEl(doc, "path", { d: b.d, class: "t-bus" });
      busPathRefs.set(b.key, { el: bEl, d: b.d });
      rulesLayer.append(bEl);
    }
    if (!isPerm && lay.operator.linkPath !== null) {
      const opL = svgEl(doc, "path", { d: lay.operator.linkPath, class: "t-op-link" });
      opLinkRef.el = opL;
      rulesLayer.append(opL);
    }
    svg.append(rulesLayer);

    // 5. Flow Layer (Flow mode) OR Read-Only Blueprint Rules Layer (Rules View)
    const flowLayer = svgEl(doc, "g", { class: "t-layer-flow" });
    const pillLayer = svgEl(doc, "g", { class: "t-layer-pills" });

    const editActorSeats =
      isPerm && Array.isArray(ctx.permActorMembers) && ctx.permActorMembers.length > 0
        ? [...ctx.permActorMembers]
        : isPerm && ctx.permActor !== "__person__" && ctx.objects.has(ctx.permActor)
          ? [ctx.permActor]
          : [];
    const showPeerRuleHints =
      isPerm && editActorSeats.length > 0 && typeof ctx.onInspectRuleAction === "function";

    /** @type {Map<string, ReturnType<typeof evaluatePermissions>>} */
    const groupPermMatrices = new Map();
    /** @type {Map<string, GroupPermissionRelation | null>} */
    const groupRelCache = new Map();

    /** @param {string} toName @returns {GroupPermissionRelation | null} */
    const editRelForTarget = (toName) => {
      if (
        editActorSeats.length === 1 &&
        permMatrix !== null &&
        ctx.permActor === editActorSeats[0]
      ) {
        const r = permMatrix.outgoing.get(toName);
        if (r === undefined) return null;
        return {
          ...r,
          allowedCount: r.effect === "allow" ? 1 : 0,
          deniedCount: r.effect === "deny" ? 1 : 0,
          isolatedCount: r.effect === "isolated" ? 1 : 0,
          total: 1,
          summary: formatPermRelationSummary(r),
        };
      }
      if (editActorSeats.length === 0) return null;
      if (groupRelCache.has(toName)) return groupRelCache.get(toName) ?? null;
      const rel = summarizeGroupPermission(ctx.rules, ctx.objects, ctx.me, editActorSeats, toName, {
        ...ruleOpts,
        matrices: groupPermMatrices,
      });
      groupRelCache.set(toName, rel);
      return rel;
    };

    if (isPerm && (permMatrix !== null || editActorSeats.length > 0)) {
      const fromBox =
        lay.anchors.get(ctx.permActor) ??
        lay.enclosures.find((e) => e.key === ctx.permActor) ??
        lay.pools.find((p) => `pool:${p.key}` === ctx.permActor);
      if (fromBox !== undefined) {
        const fcx = fromBox.x + fromBox.w / 2;
        const fcy = fromBox.y + fromBox.h / 2;
        const targetNames = [...ctx.objects.values()]
          .filter((o) => "instance" in o)
          .map((o) => String(o["seat"]))
          .filter((nm) => !editActorSeats.includes(nm) && nm !== ctx.permActor)
          .sort((a, b) => a.localeCompare(b));
        let idx = 0;
        for (const toName of targetNames) {
          const rel =
            editActorSeats.length > 0
              ? editRelForTarget(toName)
              : (permMatrix?.outgoing.get(toName) ?? null);
          if (rel === null) continue;
          const isPartial = rel.effect === "partial";
          const isBlocked = rel.effect === "deny" || rel.effect === "isolated";
          if (editActorSeats.length === 0 && rel.effect === "isolated") continue;
          const toBox = lay.anchors.get(toName);
          if (toBox === undefined || toBox === fromBox) continue;
          const tcx = toBox.x + toBox.w / 2;
          const tcy = toBox.y + toBox.h / 2;
          const dx = tcx - fcx;
          const dy = tcy - fcy;

          const horiz = Math.abs(dx) >= Math.abs(dy);
          const sx = horiz ? (dx >= 0 ? fromBox.x + fromBox.w : fromBox.x) : fcx;
          const sy = horiz ? fcy : dy >= 0 ? fromBox.y + fromBox.h : fromBox.y;
          const ex = horiz ? (dx >= 0 ? toBox.x : toBox.x + toBox.w) : tcx;
          const ey = horiz ? tcy : dy >= 0 ? toBox.y : toBox.y + toBox.h;
          const bend = (idx++ % 2 === 0 ? -1 : 1) * 24;
          const cx = Math.round((sx + ex) / 2 + (horiz ? 0 : bend));
          const cy = Math.round((sy + ey) / 2 + (horiz ? bend : 0));
          const d = `M ${Math.round(sx)} ${Math.round(sy)} Q ${cx} ${cy} ${Math.round(ex)} ${Math.round(ey)}`;

          const tierCls = isPartial
            ? "is-partial"
            : rel.effect === "deny"
              ? "is-deny"
              : rel.effect === "isolated"
                ? "is-isolated"
                : rel.maxDeliver === "passive"
                  ? "is-passive"
                  : rel.maxDeliver === "turn"
                    ? "is-turn"
                    : "is-now";
          const marker = isPartial
            ? "url(#arr-gold)"
            : rel.effect === "deny" || rel.effect === "isolated"
              ? "url(#arr-bad)"
              : rel.maxDeliver === "passive"
                ? "url(#arr-gold)"
                : rel.maxDeliver === "turn"
                  ? "url(#arr-ok)"
                  : "url(#arr-blue)";
          const edgeCls = ["t-perm-edge", tierCls, ctx.permAnimateDraw ? "is-drawing" : ""]
            .filter(Boolean)
            .join(" ");
          const edgeEl = svgEl(doc, "path", {
            d,
            class: edgeCls,
            pathLength: 100,
            "data-perm-to": toName,
            "data-perm-effect": rel.effect,
            "marker-end": marker,
          });
          if (ctx.permAnimateDraw) {
            edgeEl.style.setProperty("--stagger", `${(idx - 1) * 20}ms`);
          }
          flowLayer.append(edgeEl);

          const tPos = horiz ? 0.44 + ((idx - 1) % 3) * 0.12 : 0.5;
          const invT = 1 - tPos;
          const mx = Math.round(invT * invT * sx + 2 * invT * tPos * cx + tPos * tPos * ex);
          const my = Math.round(invT * invT * sy + 2 * invT * tPos * cy + tPos * tPos * ey);
          const partialRatio =
            isPartial && "allowedCount" in rel ? `${rel.allowedCount}/${rel.total}` : "";
          const bw = isPartial ? Math.max(34, partialRatio.length * 6.5 + 14) : 24;
          const bh = 22;
          const actorLbl =
            editActorSeats.length > 1
              ? `${editActorSeats.length} seats`
              : editActorSeats.length === 1
                ? `@${editActorSeats[0]}`
                : ctx.permActor === "__person__"
                  ? "you"
                  : `@${ctx.permActor}`;
          const permTipHead = `${actorLbl} → @${toName} · ${formatPermRelationSummary(rel)}`;
          const revRel =
            editActorSeats.length === 1 && permMatrix !== null
              ? (permMatrix.incoming.get(toName) ?? null)
              : null;
          const revNote =
            revRel !== null &&
            (revRel.effect !== rel.effect || revRel.maxDeliver !== rel.maxDeliver)
              ? ` · reverse @${toName} → ${actorLbl}: ${formatPermRelationSummary(revRel)}`
              : "";
          const permTipSub = ctx.permReadOnly
            ? `${rel.ruleSource}${revNote} · only the line owner can change rules`
            : `${rel.ruleSource}${revNote} · click for how to change rules`;
          const bg = svgEl(doc, "g", {
            class: `t-perm-badge ${tierCls} is-editable${ctx.permAnimateDraw ? " is-drawing" : ""}`,
            "data-rule-toggle-to": toName,
            "data-perm-effect": rel.effect,
            "aria-label": permTipHead,
          });
          if (ctx.permAnimateDraw) {
            bg.style.setProperty("--stagger", `${(idx - 1) * 20 + 60}ms`);
          }
          bg.append(
            svgEl(doc, "circle", { cx: mx, cy: my, r: 16, fill: "transparent" }),
            svgEl(doc, "rect", {
              x: mx - bw / 2,
              y: my - bh / 2,
              width: bw,
              height: bh,
              rx: 11,
            }),
          );
          if (isPartial) {
            const rt = svgEl(doc, "text", {
              x: mx,
              y: my + 3.2,
              "text-anchor": "middle",
              class: "t-perm-ratio",
            });
            rt.textContent = partialRatio;
            bg.append(rt);
          } else {
            const icName = isBlocked ? "ban" : "arrow-right";
            appendSvgIcon(doc, bg, icName, mx - 6, my - 6, 12, "t-perm-ic");
          }
          bg.addEventListener("mouseenter", (e) => showTip(e, permTipHead, permTipSub));
          bg.addEventListener("mousemove", (e) => showTip(e, permTipHead, permTipSub));
          bg.addEventListener("mouseleave", hideTip);
          if (editActorSeats.length > 0 && typeof ctx.onInspectRuleAction === "function") {
            const onInspect = (/** @type {Event} */ ev) => {
              ev.stopPropagation();
              hideTip();
              live().onInspectRuleAction?.([...editActorSeats], toName);
            };
            bg.addEventListener("pointerdown", (ev) => ev.stopPropagation());
            bg.addEventListener("click", onInspect);
            edgeEl.style.cursor = "pointer";
            edgeEl.addEventListener("pointerdown", (ev) => ev.stopPropagation());
            edgeEl.addEventListener("click", onInspect);
          }
          pillLayer.append(bg);
          permEdgeRefs.push({
            toName,
            idx: idx - 1,
            edgeEl,
            badgeG: bg,
            baseMx: mx,
            baseMy: my,
            lastD: d,
          });
        }
      }
    } else {
      const hasThreadFocus = ctx.highlightedThread !== null;
      for (const be of lay.boardEdges) {
        const isSeatPair = be.kind === "seat_pair";
        const seatA = isSeatPair ? be.seatA : be.from;
        const seatB = isSeatPair ? be.seatB : be.to;
        const isChosen = isSeatPair
          ? ctx.selectedSeat === be.seatA ||
            ctx.selectedSeat === be.seatB ||
            ctx.selectedNodes.has(be.seatA) ||
            ctx.selectedNodes.has(be.seatB)
          : ctx.selectedSeat === be.to ||
            ctx.selectedNodes.has(be.to) ||
            ctx.selectedNodes.has(`src:${be.from}`);
        const shownAtRest = be.atRest && (be.activeNow || ctx.showRules);
        const quiet = !shownAtRest && !isChosen ? be.quietMs : null;
        const visibleByDefault = shownAtRest || isChosen;
        const isRestHidden = !visibleByDefault && quiet === null;
        const hasFlowClass = visibleByDefault || quiet !== null;

        const isDim =
          (hasThreadFocus && !be.highlighted) ||
          (ctx.highlightAccount !== null &&
            hiSeats !== null &&
            !hiSeats.has(seatA) &&
            !hiSeats.has(seatB));

        let symCls = "";
        /** @type {string | null} */
        let markerStart = null;
        /** @type {string | null} */
        let markerEnd = null;
        /** @type {{ text: string, tone: "wake" | "refused" } | null} */
        let asymPip = null;

        if (isSeatPair) {
          const isCross = be.boundary === "cross_user";
          const allowArrow = isCross ? "url(#arr-oneway-gold)" : "url(#arr-oneway)";
          const passiveRing = isCross ? "url(#mk-passive-gold)" : "url(#mk-passive-ring)";
          if (be.symmetry === "rules_unloaded") {
            symCls = be.isRefused ? "is-rules-unloaded is-refused" : "is-rules-unloaded";
            if (be.isRefused) {
              if (be.reverse.refused || !be.forward.refused) markerStart = "url(#mk-refused)";
              if (be.forward.refused) markerEnd = "url(#mk-refused)";
            }
          } else if (be.symmetry === "both_wake") {
            symCls = "is-both-wake";
            markerStart = "url(#mk-both-dot)";
            markerEnd = "url(#mk-both-dot)";
          } else if (be.symmetry === "both_passive") {
            symCls = "is-both-passive";
            markerStart = passiveRing;
            markerEnd = passiveRing;
          } else if (be.symmetry === "asymmetric_wake" || be.symmetry === "asymmetric_tier") {
            symCls = "is-asym-wake";
            markerStart = passiveRing;
            markerEnd = allowArrow;
            asymPip = {
              text:
                be.symmetry === "asymmetric_wake"
                  ? "1 wakes"
                  : `${be.forward.maxDeliver ?? "now"}/${be.reverse.maxDeliver ?? "turn"}`,
              tone: "wake",
            };
          } else if (be.symmetry === "one_way") {
            symCls = "is-one-way";
            markerEnd = allowArrow;
          } else if (be.symmetry === "one_way_refused") {
            symCls = "is-one-way-refused";
            markerStart = "url(#mk-refused)";
            markerEnd = allowArrow;
            asymPip = { text: "1 refused", tone: "refused" };
          } else if (be.symmetry === "refused") {
            symCls = "is-refused";
            if (be.reverse.refused || !be.forward.refused) markerStart = "url(#mk-refused)";
            markerEnd = "url(#mk-refused)";
          } else {
            symCls = "is-disallowed-history";
            markerStart = "url(#mk-refused)";
            markerEnd = "url(#mk-refused)";
          }
        } else {
          symCls = "is-non-seat";
          const showArrow = be.highlighted || be.conditional || !be.activeNow;
          if (showArrow) {
            markerEnd = be.conditional ? "url(#arr-indigo)" : "url(#arr-blue)";
          }
        }

        const cls = [
          hasFlowClass ? "t-flow" : "",
          "t-pair-edge",
          symCls,
          isRestHidden ? "is-rest-only" : "",
          isChosen ? "is-chosen-hi" : "",
          be.activeNow ? "is-active-now" : "is-rule-only",
          be.conditional ? "is-cond" : "",
          be.boundary === "cross_user"
            ? "is-cross-user"
            : be.boundary === "cross_device"
              ? "is-cross-dev"
              : "",
          be.live && !be.conditional ? "is-live" : "",
          be.highlighted ? "is-hi" : "",
          isDim ? "is-dim" : "",
          quiet !== null ? "is-quiet" : "",
        ]
          .filter(Boolean)
          .join(" ");

        const pgEl = svgEl(doc, "g", {
          class: `t-pair-group${isRestHidden ? " is-rest-hidden" : ""}${quiet !== null ? " is-quiet-hidden" : ""}`,
          "data-pair": be.pairKey,
          "data-from": be.pathFrom,
          "data-to": be.pathTo,
          "data-at-rest": shownAtRest ? "1" : "0",
          ...(isSeatPair
            ? {
                "data-seat-a": be.seatA,
                "data-seat-b": be.seatB,
                "data-ways": be.ways,
                "data-symmetry": be.symmetry,
                "data-alike": be.alike ? "1" : "0",
                "data-dir-ab": `${be.directions.aToB.effect}:${be.directions.aToB.maxDeliver ?? "none"}`,
                "data-dir-ba": `${be.directions.bToA.effect}:${be.directions.bToA.maxDeliver ?? "none"}`,
                "data-written": be.hasWritten ? String(be.writtenTotal) : "0",
              }
            : {}),
        });

        const lineEl = svgEl(doc, "path", {
          d: be.d,
          class: cls,
          "data-from": be.pathFrom,
          "data-to": be.pathTo,
          "data-pair": be.pairKey,
          ...(markerStart !== null ? { "marker-start": markerStart } : {}),
          ...(markerEnd !== null ? { "marker-end": markerEnd } : {}),
        });
        // The board is drawn anew all the time: how far it has faded goes by when that began. Not as
        // a `style` attribute, which the page's Content-Security-Policy drops.
        if (quiet !== null) {
          lineEl.style.setProperty("animation-delay", `-${Math.round(quiet)}ms`);
        }
        const hitEl = svgEl(doc, "path", {
          d: be.d,
          class: "t-pair-hit",
          "aria-label": be.tooltipHead,
        });
        pgEl.append(lineEl, hitEl);

        /** @type {SVGElement | null} */
        let pipEl = null;
        if (asymPip !== null) {
          const pw = Math.max(38, asymPip.text.length * 5.6 + 10);
          const ph = 15;
          pipEl = svgEl(doc, "g", {
            class: `t-asym-pip is-${asymPip.tone}`,
            "data-asym-pip": be.pairKey,
          });
          pipEl.append(
            svgEl(doc, "rect", {
              x: be.mx - pw / 2,
              y: be.my - ph / 2,
              width: pw,
              height: ph,
              rx: 7.5,
              class: "t-asym-pip-bg",
            }),
          );
          const pt = svgEl(doc, "text", {
            x: be.mx,
            y: be.my + 2.8,
            "text-anchor": "middle",
            class: "t-asym-pip-txt",
          });
          pt.textContent = asymPip.text;
          pipEl.append(pt);
          pgEl.append(pipEl);
        }

        pgEl.addEventListener("mouseenter", (e) => {
          if (viewportEl.classList.contains("is-dragging-node")) return;
          pgEl.classList.add("is-edge-hover");
          showTip(e, be.tooltipHead, be.tooltipSub);
        });
        pgEl.addEventListener("mousemove", (e) => {
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(e, be.tooltipHead, be.tooltipSub);
        });
        pgEl.addEventListener("mouseleave", (e) => {
          pgEl.classList.remove("is-edge-hover");
          const relEl = /** @type {Element | null} */ (e.relatedTarget);
          if (hoveredSeatViaEdge !== null) {
            const relNode = relEl?.closest?.(".t-node");
            const relFlame = relEl?.closest?.(".t-rescue-flame");
            const backOnSeat =
              (relNode !== null &&
                relNode !== undefined &&
                relNode.getAttribute("data-seat") === hoveredSeatViaEdge) ||
              (relFlame !== null &&
                relFlame !== undefined &&
                relFlame.getAttribute("data-ephemeral-seat") === hoveredSeatViaEdge);
            if (!backOnSeat) {
              hoveredSeatViaEdge = null;
              setHoverSeatFocus(null);
            }
          }
          hideTip();
        });

        boardEdgeRefs.set(be.id, {
          groupEl: pgEl,
          lineEl,
          hitEl,
          pipEl,
          seatA,
          seatB,
          baseMx: be.mx,
          baseMy: be.my,
          d: be.d,
        });
        flowLayer.append(pgEl);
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
        gt.textContent = gate.maxDeliver === "passive" ? "passive gate" : `${gate.maxDeliver} gate`;
        gg.append(gt);
        const seatWord = gate.seats.length === 1 ? "seat" : "seats";
        const gateTipHead = `Cross-user gate · max ${gate.maxDeliver}`;
        const gateTipSub = `${gate.fromUser} → ${gate.toUser} (${gate.seats.length} ${seatWord}) · click for permission lens`;
        gg.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          live().onInspectAirlock(gate);
        });
        gg.addEventListener("mouseenter", (e) => showTip(e, gateTipHead, gateTipSub));
        gg.addEventListener("mousemove", (e) => showTip(e, gateTipHead, gateTipSub));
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
        if (isPerm) live().onSelectPermActor("__person__");
        else live().onClickOperator();
      },
    });
    const opTipHead = `Operator · ${op.name} (you)`;
    const opTipSub = isPerm
      ? "Inspect permissions as you"
      : "Operator node · click to open quick jump (⌘K)";
    opg.addEventListener("mouseenter", (e) => {
      if (viewportEl.classList.contains("is-dragging-node")) return;
      showTip(e, opTipHead, opTipSub);
    });
    opg.addEventListener("mousemove", (e) => {
      if (viewportEl.classList.contains("is-dragging-node")) return;
      showTip(e, opTipHead, opTipSub);
    });
    opg.addEventListener("mouseleave", hideTip);
    opGroupRef.el = opg;
    svg.append(opg);

    // 8. Inbound Sources — Pointed Signal Intake Wedges (NOT boxes!) + "Sources" heading
    if (lay.sources.length > 0) {
      const minSrcX = Math.min(...lay.sources.map((s) => s.x));
      const minSrcY = Math.min(...lay.sources.map((s) => s.y));
      const srcHead = svgEl(doc, "text", {
        x: minSrcX + 4,
        y: Math.max(12, minSrcY - 8),
        class: `t-src-heading${isPerm ? " is-dim" : ""}`,
        "data-sources-heading": "1",
      });
      srcHead.textContent = "Sources";
      srcHeadEl = srcHead;
      svg.append(srcHead);
    }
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
          if (upEv.shiftKey) live().onToggleNodeSelect(srcKey);
        },
      });
      const srcTipHead = `${s.name} · ${off ? "not connected" : "connected"}`;
      const srcTipSub =
        "A source: a script, a timer or a connector that sends messages here. Nothing can be sent to it.";
      sg.addEventListener("mouseenter", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        showTip(e, srcTipHead, srcTipSub);
      });
      sg.addEventListener("mousemove", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        showTip(e, srcTipHead, srcTipSub);
      });
      sg.addEventListener("mouseleave", hideTip);
      srcGroupRefs.set(srcKey, { el: sg, x: s.x, y: s.y });
      svg.append(sg);
    }

    // 9. Wildcard Pool Modules — Clean Stacked Card Deck (166×54, exact visual match to Seat Cards)
    for (const p of lay.pools) {
      const anyHi = hiSeats !== null && p.seats.some((s) => hiSeats.has(String(s["seat"])));
      const isDim = isPerm ? false : hiSeats !== null && !anyHi;
      const poolKey = `pool:${p.key}`;
      const isMulti = ctx.selectedNodes.has(poolKey);
      const isPoolActor = isPerm && ctx.permActor === poolKey;
      const pg = svgEl(doc, "g", {
        class: `t-pool${isDim ? " is-dim" : ""}${isMulti ? " is-multi-sel" : ""}${isPoolActor ? " perm-actor" : ""}`,
        "data-pool-key": p.key,
        "data-drag-key": poolKey,
      });
      // Stepped stacked-card backing layers (clean deck metaphor, zero protruding circles)
      pg.append(
        svgEl(doc, "rect", {
          x: p.x + 8,
          y: p.y + 5,
          width: p.w - 16,
          height: p.h,
          rx: 7,
          class: "t-pool-deck-2",
        }),
        svgEl(doc, "rect", {
          x: p.x + 4,
          y: p.y + 2.5,
          width: p.w - 8,
          height: p.h,
          rx: 7,
          class: "t-pool-deck-1",
        }),
        svgEl(doc, "rect", {
          x: p.x,
          y: p.y,
          width: p.w,
          height: p.h,
          rx: 8,
          class: "t-pool-box",
        }),
      );

      // Left count tile matching seat card avatar footprint (34×34)
      const badgeX = p.x + 10;
      const badgeY = p.y + 10;
      const badgeSize = 34;
      const leadState = p.working > 0 ? "working" : p.idle > 0 ? "idle" : "stopped";
      pg.append(
        svgEl(doc, "rect", {
          x: badgeX,
          y: badgeY,
          width: badgeSize,
          height: badgeSize,
          rx: 7,
          class: `t-pool-badge is-${leadState}`,
        }),
      );
      const cntTxt = svgEl(doc, "text", {
        x: badgeX + badgeSize / 2,
        y: badgeY + 21.5,
        "text-anchor": "middle",
        class: "t-pool-count",
      });
      cntTxt.textContent = String(p.seats.length);
      pg.append(cntTxt);
      pg.append(
        svgEl(doc, "circle", {
          cx: badgeX + badgeSize - 2,
          cy: badgeY + badgeSize - 2,
          r: 3,
          class: `t-dot-${leadState}`,
        }),
      );

      const textX = badgeX + badgeSize + 9;
      const pt = svgEl(doc, "text", { x: textX, y: p.y + 22, class: "t-pool-title" });
      pt.textContent = visible(clip(p.prefix, 11));
      pg.append(pt);

      appendSvgIcon(doc, pg, "chevron-down", p.x + p.w - 20, p.y + 13, 12, "t-pool-chev");

      /** @type {string[]} */
      const sumParts = [];
      if (p.working > 0) sumParts.push(`${p.working} busy`);
      if (p.idle > 0) sumParts.push(`${p.idle} idle`);
      if (sumParts.length === 0 && p.stopped > 0) sumParts.push(`${p.stopped} stopped`);
      const sumText = sumParts.join(" · ") || `${p.seats.length} seats`;
      const sub = svgEl(doc, "text", { x: textX, y: p.y + 39, class: "t-pool-cnt" });
      sub.textContent = visible(clip(sumText, 16));
      pg.append(sub);

      bindDraggable(pg, {
        offsetKey: poolKey,
        multiSelectable: true,
        leadBox: p,
        onClick: (upEv) => {
          hideTip();
          if (isPerm) {
            const members = p.seats.map((s) => String(s["seat"]));
            if (members.length > 0) live().onSelectPermGroup?.(poolKey, members);
            return;
          }
          if (upEv.shiftKey) live().onToggleNodeSelect(poolKey);
          else live().onTogglePool(p.key);
        },
      });
      const poolTipHead = `${p.prefix} group (${p.seats.length} seats)`;
      const poolTipSub = `${p.working} busy · ${p.idle} idle · ${p.stopped} stopped · click to expand`;
      pg.addEventListener("mouseenter", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        showTip(e, poolTipHead, poolTipSub);
      });
      pg.addEventListener("mousemove", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        showTip(e, poolTipHead, poolTipSub);
      });
      pg.addEventListener("mouseleave", hideTip);
      poolGroupRefs.set(poolKey, { el: pg, x: p.x, y: p.y });
      svg.append(pg);
    }

    /** @type {string | null} */
    let hoveredSeatViaEdge = null;

    // Zero-re-render, zero-DOM-query hover & drag focus: reveals all single-pair lines touching `seatName`!
    /** @param {string | null} seatName */
    const setHoverSeatFocus = (seatName) => {
      if (isPerm) return;
      const active = seatName !== null;
      svg.classList.toggle("is-seat-hover", active);
      /** @type {Set<string>} */
      const peers = new Set();
      if (seatName !== null) peers.add(seatName);
      for (const ref of boardEdgeRefs.values()) {
        const hit = seatName !== null && (ref.seatA === seatName || ref.seatB === seatName);
        ref.groupEl.classList.toggle("is-hover-open", hit);
        ref.lineEl.classList.toggle("is-hover-hi", hit);
        if (hit) {
          peers.add(ref.seatA);
          peers.add(ref.seatB);
        }
      }
      for (const [s, nRef] of nodeGroupRefs) {
        nRef.el.classList.toggle("is-hover-peer", seatName !== null && peers.has(s));
      }
      for (const [s, rRef] of rescueBadgeRefs) {
        rRef.el.classList.toggle("is-hover-peer", seatName !== null && peers.has(s));
      }
    };

    // 10. Hub Command Core (Octagonal Nucleus) & Seat Pods (Tactile Capsules)
    for (const n of lay.nodes) {
      const st = stateClass(n.obj["state"]);
      const isSel = ctx.selectedSeat === n.name;
      const isMulti = ctx.selectedNodes.has(n.name);
      const isHi = hiSeats?.has(n.name) ?? false;
      const activePass =
        !ctx.activeOnly || st === "working" || st === "blocked" || st === "failed" || n.isHub;

      // Permission Lens role classes
      let permCls = "";
      let showManageRing = false;
      if (isPerm && (permMatrix !== null || editActorSeats.length > 0)) {
        const isGroupSelection = editActorSeats.length > 0 && ctx.permActor !== editActorSeats[0];
        if (ctx.permActor === n.name || (isGroupSelection && editActorSeats.includes(n.name))) {
          permCls = "perm-actor";
        } else {
          const rel =
            editActorSeats.length > 0
              ? editRelForTarget(n.name)
              : (permMatrix?.outgoing.get(n.name) ?? null);
          if (rel === null || rel.effect === "isolated") permCls = "perm-isolated";
          else if (rel.effect === "deny") permCls = "perm-deny";
          else if (rel.effect === "partial") permCls = "perm-partial";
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

      const isEphemeral = !n.isHub && !n.isBlackbox && Boolean(ctx.ephemeralSeats?.has(n.name));
      const ephMeta =
        isEphemeral && typeof (/** @type {any} */ (ctx.ephemeralSeats)?.get) === "function"
          ? /** @type {any} */ (ctx.ephemeralSeats).get(n.name)
          : undefined;
      const rbCause =
        ctx.replyBlockedCauses instanceof Map
          ? (ctx.replyBlockedCauses.get(`${ctx.line ?? ""}\0${n.name}`) ?? null)
          : null;
      const rb = !n.isBlackbox
        ? describeReplyBlocked(n.obj["reply_blocked"], { cause: rbCause })
        : null;
      const openExp =
        !n.isBlackbox && !n.isForeign
          ? describeSeatOpenExposure(n.obj, { localDevice: ctx.localDevice })
          : null;
      const unaskedOpen = openExp?.opensUnasked === true ? openExp : null;
      const bottomPillBusy = st === "blocked" || st === "failed" || rb !== null;
      const hasUnaskedTopPip = unaskedOpen !== null && bottomPillBusy;

      const isOfflineSeat = isSeatOffline(n.obj, st);
      const ng = svgEl(doc, "g", {
        class: [
          "t-node",
          `st-${st}`,
          isOfflineSeat ? "is-offline" : "",
          n.isHub ? "is-hub" : "",
          n.isBlackbox ? "is-blackbox" : "",
          isEphemeral ? "is-ephemeral" : "",
          rb !== null ? "is-reply-blocked" : "",
          rb?.passesByItself ? "is-reply-pending" : "",
          unaskedOpen !== null ? "is-open-unasked" : "",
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
        ...(lay.team ? { "data-seat-owner": n.user } : {}),
        ...(rb !== null ? { "data-reply-blocked": rb.reason } : {}),
        ...(unaskedOpen !== null ? { "data-open-unasked": "1" } : {}),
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
              : st === "blocked"
                ? "ask"
                : st === "working"
                  ? "working"
                  : null;
          if (sheenKind !== null) {
            const gradId =
              sheenKind === "failed"
                ? "bat-wash-fail"
                : sheenKind === "ask"
                  ? "bat-wash-ask"
                  : sheenKind === "working"
                    ? "bat-wash-working"
                    : "bat-wash-done";
            ng.append(
              svgEl(doc, "rect", {
                x: n.x,
                y: n.y,
                width: n.w,
                height: n.h,
                rx: 8,
                fill: `url(#${gradId})`,
                "pointer-events": "none",
                class: `t-state-sheen is-${sheenKind}`,
              }),
            );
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

      const seatInfo = !n.isBlackbox ? seatDisplayInfo(n.obj, n.name, ctx.localDevice) : null;
      const liveSeatTitle = seatInfo ? (seatInfo.title ?? seatInfo.sessionName) : null;
      const hasPrimaryStar = !n.isBlackbox && Boolean(ctx.primarySeats?.has(n.name));
      const hasPairRow =
        !n.isBlackbox &&
        seatInfo !== null &&
        ((seatInfo.kind === "title" && seatInfo.title !== null) ||
          (seatInfo.kind === "session" && seatInfo.sessionName !== null));
      /**
       * Estimates conservative pixel width for CJK, fullwidth, emoji, and proportional/mono Latin
       * glyphs so seat titles and subtitles stay clear of right-side icons and status pills.
       * @param {string} s
       * @param {number} fontPx
       * @param {boolean} mono
       */
      const measureCardTextPx = (s, fontPx, mono) => {
        let hasWide = false;
        for (const ch of s) {
          const code = ch.codePointAt(0) ?? 0;
          if (code >= 0x1100 || (code >= 0x2460 && code <= 0x27bf)) {
            hasWide = true;
            break;
          }
        }
        let px = 0;
        for (const ch of s) {
          const code = ch.codePointAt(0) ?? 0;
          if (code >= 0x1100 || (code >= 0x2460 && code <= 0x27bf)) {
            px += fontPx * (mono ? 1.05 : 1.1);
          } else if (code === 0x2026 || code === 0x201c || code === 0x201d) {
            px += fontPx * (hasWide ? 1.0 : 0.58);
          } else if (mono) {
            px += fontPx * 0.62;
          } else if ("MWmw@%#&GOQDUHN".includes(ch)) {
            px += fontPx * 0.84;
          } else if ("ABCEFJKLPRSTVXYZ".includes(ch)) {
            px += fontPx * 0.66;
          } else if ("ilI1.,:;!|'\" -/()".includes(ch)) {
            px += fontPx * 0.33;
          } else if ("srtfj".includes(ch)) {
            px += fontPx * 0.44;
          } else {
            px += fontPx * 0.56;
          }
        }
        return px;
      };
      /**
       * @param {string} core
       * @param {number} fontPx
       * @param {number} maxPx
       * @param {{ mono?: boolean, format?: (s: string) => string }} [fitOpts]
       */
      const fitCardTextPx = (core, fontPx, maxPx, fitOpts = {}) => {
        const mono = fitOpts.mono === true;
        const fmt = fitOpts.format ?? ((/** @type {string} */ s) => s);
        const full = fmt(core);
        if (measureCardTextPx(full, fontPx, mono) <= maxPx) return full;
        const chars = [...core];
        let best = fmt(chars.length > 0 ? `${chars[0]}…` : "…");
        for (let i = 1; i <= chars.length; i++) {
          const trimmed = chars.slice(0, i).join("").trimEnd();
          if (trimmed === "") continue;
          const cand = fmt(`${trimmed}…`);
          if (measureCardTextPx(cand, fontPx, mono) <= maxPx) {
            best = cand;
          } else {
            break;
          }
        }
        return best;
      };

      // Spec §4.13 / #1134: on multi-person lines, state every seat's owner by name (not color
      // alone), explicitly labeling `user: null` off-computer seats as `owner unknown`.
      const isUnknownOwner = n.user === "unknown";
      const ownerCardName = isUnknownOwner
        ? "owner unknown"
        : !n.isForeign && (n.user === "you" || n.user === "")
          ? "you"
          : shortUserHandle(n.user);
      const ownerTooltipTag = isUnknownOwner
        ? "owner unknown"
        : n.isForeign
          ? `owner: ${n.user}`
          : `owner: ${n.user} (you)`;
      const ownerInMiddleRow = lay.team && n.isBlackbox;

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
          state: isOfflineSeat ? "offline" : st,
          seat: n.name,
        });
        if (ctx.onCustomizeAvatar !== undefined) {
          avSlot.addEventListener("pointerdown", (e) => {
            e.stopPropagation();
          });
          avSlot.addEventListener("click", (e) => {
            e.stopPropagation();
            live().onCustomizeAvatar?.(n.name, avSlot);
          });
        }
        const dotX = avX + avSize - 2;
        const dotY = avY + avSize - 2;
        if (st === "working" || st === "blocked" || st === "failed") {
          ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 3.6, class: `t-beacon ${st}` }));
        }
        ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 2.9, class: `t-dot-${st}` }));

        const titleFontPx = n.isHub ? 13 : 12;
        const topRightReserve = (hasPrimaryStar ? 40 : 26) + (hasUnaskedTopPip ? 14 : 0);
        const topRightLimit = n.w - topRightReserve;
        const maxTopPx = Math.max(36, topRightLimit - (textLeft - n.x));
        const maxPairSubPx = Math.max(36, n.w - 26 - (textLeft - n.x));
        const nameY = n.y + (n.isHub ? (hasPairRow ? 18.5 : 25) : hasPairRow ? 15.5 : 22);
        const pairSubY = nameY + (n.isHub ? 14.5 : 14);
        const nm = svgEl(doc, "text", {
          x: textLeft,
          y: nameY,
          class: "t-node-name",
        });
        if (seatInfo?.kind === "title" && seatInfo.title !== null) {
          nm.textContent = visible(
            fitCardTextPx(seatInfo.title, titleFontPx, maxTopPx, { format: quoted }),
          );
          ng.append(nm);
          const idTxt = svgEl(doc, "text", {
            x: textLeft,
            y: pairSubY,
            class: "t-node-sub t-node-handle",
          });
          idTxt.textContent = visible(
            fitCardTextPx(n.name, 10, maxPairSubPx, {
              mono: true,
              format: (s) => `@${s}`,
            }),
          );
          ng.append(idTxt);
        } else if (seatInfo?.kind === "session" && seatInfo.sessionName !== null) {
          nm.textContent = visible(
            fitCardTextPx(n.name, titleFontPx, maxTopPx, {
              format: (s) => `@${s}`,
            }),
          );
          ng.append(nm);
          const sessTxt = svgEl(doc, "text", {
            x: textLeft,
            y: pairSubY,
            class: "t-node-sub t-node-handle",
          });
          sessTxt.textContent = visible(
            fitCardTextPx(seatInfo.sessionName, 10, maxPairSubPx, {
              mono: true,
              format: (s) => `session ${quoted(s)}`,
            }),
          );
          ng.append(sessTxt);
        } else {
          nm.textContent = visible(fitCardTextPx(n.name, titleFontPx, maxTopPx));
          ng.append(nm);
        }
      } else {
        const dotX = n.x + (n.isHub ? 18 : 15);
        const dotY = n.y + (ownerInMiddleRow ? (n.isHub ? 18 : 15.5) : n.isHub ? 22 : 19);
        if (st === "working" || st === "blocked" || st === "failed") {
          ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 4, class: `t-beacon ${st}` }));
        }
        ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 3.5, class: `t-dot-${st}` }));
        const nm = svgEl(doc, "text", { x: dotX + 10, y: dotY + 4, class: "t-node-name" });
        nm.textContent = visible(clip(n.name, n.isHub ? 16 : 14));
        ng.append(nm);
        if (ownerInMiddleRow) {
          const ownTxt = svgEl(doc, "text", {
            x: textLeft,
            y: dotY + 18,
            class: "t-node-sub t-node-handle",
          });
          ownTxt.textContent = visible(
            fitCardTextPx(ownerCardName, 10, Math.max(48, n.w - 28), { mono: true }),
          );
          ng.append(ownTxt);
        }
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

      // D2 45° lineless flat rescue flame badge on top-right shoulder of seats needing rescue.
      // Mounted as a sibling overlay so the seat card keeps its true 166x54 bounding box.
      /** @type {SVGElement | null} */
      let rescueBadge = null;
      if (isEphemeral) {
        const fg = svgEl(doc, "g", {
          class: ["t-rescue-flame", isSel && !isPerm ? "is-selected" : "", isDim ? "is-dim" : ""]
            .filter(Boolean)
            .join(" "),
          "data-ephemeral-seat": n.name,
        });
        const fx = n.x + n.w - 22;
        const fy = n.y - 16;
        appendSvgRescueFlame(doc, fg, fx, fy, 26, "t-rescue-glyph");
        const ephTipSub = ephMeta?.taskTitle
          ? `${ephMeta.taskTitle} · click to inspect`
          : "Needs rescue · click to inspect";
        fg.addEventListener("mouseenter", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          hoveredSeatViaEdge = null;
          setHoverSeatFocus(n.name);
          showTip(e, "Needs rescue", ephTipSub);
        });
        fg.addEventListener("mousemove", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(e, "Needs rescue", ephTipSub);
        });
        fg.addEventListener("mouseleave", (e) => {
          const relEl = /** @type {Element | null} */ (e.relatedTarget);
          const relNode = relEl?.closest?.(".t-node");
          if (
            relNode !== null &&
            relNode !== undefined &&
            relNode.getAttribute("data-seat") === n.name
          ) {
            return;
          }
          const relPair = relEl?.closest?.(".t-pair-group");
          if (
            relPair !== null &&
            relPair !== undefined &&
            (relPair.getAttribute("data-seat-a") === n.name ||
              relPair.getAttribute("data-seat-b") === n.name ||
              relPair.getAttribute("data-to") === n.name)
          ) {
            hoveredSeatViaEdge = n.name;
            return;
          }
          hoveredSeatViaEdge = null;
          setHoverSeatFocus(null);
          hideTip();
        });
        fg.addEventListener("pointerdown", (e) => e.stopPropagation());
        fg.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          live().onSelectSeat(n.name);
        });
        rescueBadge = fg;
      }

      // External Dream Cloud floating above the seat's top-right shoulder (100% decoupled from avatar!)
      // Pure lineless flat puffy silhouette (zero stroke/border) matching Batolin's flat shape critters.
      const seatBg = !n.isBlackbox ? seatBackground(n.obj) : null;
      const seatClosed = parseSeatClosed(n.obj["closed"]);
      const seatElsewhere = !isSeatOnThisComputer(n.obj, ctx.localDevice ?? null);
      if (seatBg !== null) {
        const allPaused = seatBg.count === 0 && seatBg.pausedCount > 0;
        const cloudRight = n.x + n.w - 6 - (isEphemeral ? 24 : 0);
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
          ? `☁ Background paused (${seatBg.pausedCount})`
          : `☁ Background running (${seatBg.count})`;
        const tipLines =
          seatBg.items.length > 0
            ? seatBg.items
                .slice(0, 3)
                .map((it) => `${it.paused ? "⏸" : "•"} ${it.label}`)
                .join(" / ")
            : seatBg.summary;
        const bgTipSub = `${tipLines} · click to inspect background tasks`;
        cg.addEventListener("mouseenter", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(e, tipTitle, bgTipSub);
        });
        cg.addEventListener("mousemove", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(e, tipTitle, bgTipSub);
        });
        cg.addEventListener("mouseleave", hideTip);
        cg.addEventListener("pointerdown", (e) => e.stopPropagation());
        cg.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          live().onSelectSeat(n.name);
        });
        ng.append(cg);
      }

      // 0061 Hours without work: lightweight shoulder badge preserving real seat state (never offline)
      if (seatClosed !== null) {
        const bgReserve = seatBg !== null ? (seatBg.count >= 10 ? 40 : 36) : 0;
        const ephReserve = isEphemeral ? 24 : 0;
        const badgeW = 46;
        const badgeH = 15;
        const badgeX = Math.max(n.x + 6, n.x + n.w - 6 - ephReserve - bgReserve - badgeW);
        const badgeY = n.y - 10;
        const closedG = svgEl(doc, "g", {
          class: `t-closed-badge${n.isForeign ? " is-foreign" : ""}`,
          "data-closed-seat": n.name,
        });
        const closedTitle = svgEl(doc, "title", {});
        closedTitle.textContent = formatSeatClosedTooltip(
          seatClosed,
          n.isForeign,
          Date.now(),
          seatElsewhere,
        );
        closedG.append(
          closedTitle,
          svgEl(doc, "rect", {
            x: badgeX,
            y: badgeY,
            width: badgeW,
            height: badgeH,
            rx: 4,
            class: "t-closed-badge-bg",
          }),
        );
        const cLbl = svgEl(doc, "text", {
          x: badgeX + badgeW / 2,
          y: badgeY + 10.5,
          "text-anchor": "middle",
          class: "t-closed-badge-txt",
        });
        cLbl.textContent = "Closed";
        closedG.append(cLbl);
        ng.append(closedG);
      }

      // 0034 primary.list visual anchor star on owned primary seats
      if (!n.isBlackbox && ctx.primarySeats?.has(n.name)) {
        appendSvgIcon(
          doc,
          ng,
          "star-solid",
          n.x + n.w - (hasUnaskedTopPip ? 49 : 36),
          n.y + (n.isHub ? 15 : 13.5),
          9,
          "t-primary-star",
        );
      }
      // 0065 compact top-right warning pip when bottom-right pill slot is already occupied
      if (hasUnaskedTopPip && unaskedOpen !== null) {
        const pipX = n.x + n.w - 31;
        const pipY = n.y + (n.isHub ? 19.5 : 18);
        const ug = svgEl(doc, "g", {
          class: "t-unasked-pip",
          "data-unasked-pill": n.name,
        });
        const uTitle = svgEl(doc, "title", {});
        uTitle.textContent = unaskedOpen.fullText;
        const uTxt = svgEl(doc, "text", {
          x: pipX,
          y: pipY + 3.1,
          "text-anchor": "middle",
          class: "t-unasked-pip-txt",
        });
        uTxt.textContent = "!";
        ug.append(
          uTitle,
          svgEl(doc, "circle", {
            cx: pipX,
            cy: pipY,
            r: 5.5,
            class: "t-unasked-pip-bg",
          }),
          uTxt,
        );
        ng.append(ug);
      }

      const signals =
        /** @type {{ steps?: { done?: number, total?: number, current?: string }, activity?: { last_tool?: string } } | undefined} */ (
          n.obj["signals"]
        );
      const preview =
        /** @type {{ steps?: { done?: number, total?: number, current?: string }, host?: string } | undefined} */ (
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
      } else if (rb !== null) {
        const rg = svgEl(doc, "g", {
          class: `t-reply-pill${rb.passesByItself ? " is-pending" : ""}`,
        });
        const rTitle = svgEl(doc, "title", {});
        rTitle.textContent = rb.fullText;
        const pillW = 48;
        const pillX = n.x + n.w - pillW - 10;
        rg.append(
          rTitle,
          svgEl(doc, "rect", {
            x: pillX,
            y: n.y + n.h - 20,
            width: pillW,
            height: 14,
            rx: 4,
            class: rb.passesByItself ? "t-reply-pill-bg is-pending" : "t-reply-pill-bg",
          }),
        );
        const rTxt = svgEl(doc, "text", {
          x: pillX + pillW / 2,
          y: n.y + n.h - 10,
          "text-anchor": "middle",
          class: rb.passesByItself ? "t-reply-pill-txt is-pending" : "t-reply-pill-txt",
        });
        rTxt.textContent = rb.passesByItself ? "Pending" : "No reply";
        rg.append(rTxt);
        ng.append(rg);
      } else if (unaskedOpen !== null) {
        const ug = svgEl(doc, "g", {
          class: "t-unasked-pill",
          "data-unasked-pill": n.name,
        });
        const uTitle = svgEl(doc, "title", {});
        uTitle.textContent = unaskedOpen.fullText;
        const pillW = 48;
        const pillX = n.x + n.w - pillW - 10;
        ug.append(
          uTitle,
          svgEl(doc, "rect", {
            x: pillX,
            y: n.y + n.h - 20,
            width: pillW,
            height: 14,
            rx: 4,
            class: "t-unasked-pill-bg",
          }),
        );
        const uTxt = svgEl(doc, "text", {
          x: pillX + pillW / 2,
          y: n.y + n.h - 10,
          "text-anchor": "middle",
          class: "t-unasked-pill-txt",
        });
        uTxt.textContent = unaskedOpen.badge ?? "No ask";
        ug.append(uTxt);
        ng.append(ug);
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

      const ctxRead = n.isBlackbox ? null : contextReading(n.obj);
      const health = ctxRead?.kind === "known" ? ctxRead : null;
      const hasReplyPill = rb !== null && st !== "blocked" && st !== "failed";
      const hasUnaskedPill =
        !hasReplyPill && unaskedOpen !== null && st !== "blocked" && st !== "failed";
      const hasWideBottomPill = hasReplyPill || hasUnaskedPill;
      const hasStepsPill =
        !hasWideBottomPill &&
        st !== "blocked" &&
        st !== "failed" &&
        steps !== undefined &&
        typeof steps.done === "number" &&
        typeof steps.total === "number";
      const hasMiddleRow = hasPairRow || ownerInMiddleRow;
      const barX = textLeft;
      const barY =
        n.y +
        n.h -
        (hasMiddleRow ? (health !== null ? (n.isHub ? 7.5 : 5.5) : n.isHub ? 10 : 9) : 11);
      const rightReserve = hasWideBottomPill
        ? health !== null && health.tier !== "healthy"
          ? 68
          : 64
        : 48;
      const barW = Math.max(24, n.x + n.w - rightReserve - barX);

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
          y: barY - (hasPairRow ? 3.5 : 4),
          class: `t-node-sub t-node-ctx is-${health.tier}`,
          ...(ctxRead?.kind === "known" && ctxRead.detailLabel !== ctxRead.shortLabel
            ? { "data-ctx-detail": ctxRead.detailLabel }
            : {}),
        });
        const tool = signals?.activity?.last_tool;
        const pctOnly = `${health.pct}%`;
        const ownerPct = `${ownerCardName} · ${pctOnly}`;
        const rawHealthSub = lay.team
          ? measureCardTextPx(ownerPct, 10, true) <= barW
            ? ownerPct
            : ownerCardName
          : pctOnly;
        const availToolChars = Math.floor(
          (barW - measureCardTextPx(rawHealthSub, 10, true) - 10) / 6,
        );
        const fullHealthSub =
          !lay.team && tool && availToolChars >= 4
            ? `${clip(tool, availToolChars)} ${pctOnly}`
            : rawHealthSub;
        sub.textContent = visible(fitCardTextPx(fullHealthSub, 10, barW, { mono: true }));
        ng.append(sub);
      } else {
        const isBlockedReplyText = !n.isBlackbox && rb !== null && !hasReplyPill;
        const showTokensOnly =
          !n.isBlackbox && !isBlockedReplyText && ctxRead?.kind === "tokens_only";
        const subRightReserve = hasWideBottomPill
          ? 64
          : st === "blocked" || st === "failed" || hasStepsPill
            ? 46
            : 10;
        const maxSubPx = Math.max(28, n.x + n.w - subRightReserve - barX);
        const baseSub =
          rb !== null && !hasReplyPill
            ? rb.passesByItself
              ? "Pending"
              : "No reply"
            : seatStateLabel(n.obj, st);
        if (showTokensOnly) {
          const tokW = measureCardTextPx(ctxRead.shortLabel, 10, true);
          const leftAvailPx = maxSubPx - tokW - 5;
          const needOwnerHere = lay.team && !ownerInMiddleRow;
          const leftRaw = needOwnerHere
            ? measureCardTextPx(`${ownerCardName} · ${baseSub}`, 10, true) <= leftAvailPx
              ? `${ownerCardName} · ${baseSub}`
              : ownerCardName
            : baseSub;
          if (leftAvailPx >= (needOwnerHere ? 18 : 26)) {
            const sub = svgEl(doc, "text", {
              x: barX,
              y: barY,
              class: "t-node-sub",
            });
            sub.textContent = visible(fitCardTextPx(leftRaw, 10, leftAvailPx, { mono: true }));
            ng.append(sub);
            const tokEl = svgEl(doc, "text", {
              x: n.x + n.w - subRightReserve,
              y: barY,
              "text-anchor": "end",
              class: "t-node-sub t-node-ctx is-tokens",
              "data-ctx-tokens": String(ctxRead.usedTokens),
            });
            tokEl.textContent = visible(ctxRead.shortLabel);
            ng.append(tokEl);
          } else {
            if (needOwnerHere) {
              const sub = svgEl(doc, "text", {
                x: barX,
                y: barY,
                class: "t-node-sub",
              });
              sub.textContent = visible(
                fitCardTextPx(ownerCardName, 10, Math.max(16, maxSubPx - Math.min(tokW, 36)), {
                  mono: true,
                }),
              );
              ng.append(sub);
            }
            const tokEl = svgEl(doc, "text", {
              x: needOwnerHere ? n.x + n.w - subRightReserve : barX,
              y: barY,
              ...(needOwnerHere ? { "text-anchor": "end" } : {}),
              class: "t-node-sub t-node-ctx is-tokens",
              "data-ctx-tokens": String(ctxRead.usedTokens),
            });
            tokEl.textContent = visible(
              fitCardTextPx(ctxRead.shortLabel, 10, maxSubPx, { mono: true }),
            );
            ng.append(tokEl);
          }
        } else {
          const rawSub = !lay.team || ownerInMiddleRow ? baseSub : `${baseSub} · ${ownerCardName}`;
          const sub = svgEl(doc, "text", {
            x: barX,
            y: barY,
            class: rb !== null && !hasReplyPill ? "t-node-sub is-reply-blocked" : "t-node-sub",
          });
          sub.textContent = visible(fitCardTextPx(rawSub, 10, maxSubPx, { mono: true }));
          ng.append(sub);
        }
      }

      // Messages that could not be put into its session (4.14 failed_deliveries): on the avatar.
      const lost = Number(n.obj["failed_deliveries"] ?? 0);
      if (!n.isBlackbox && lost > 0) {
        const g = svgEl(doc, "g", { class: "t-lost" });
        const say = svgEl(doc, "title", {});
        say.textContent = `${lost} ${lost === 1 ? "message" : "messages"} could not be put into this session`;
        const count = svgEl(doc, "text", { x: n.x + 10, y: n.y + 12.6, class: "t-lost-n" });
        count.textContent = lost > 9 ? "9+" : String(lost);
        g.append(say, svgEl(doc, "circle", { cx: n.x + 10, cy: n.y + 9.5, r: 7 }), count);
        ng.append(g);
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
        const portTipHead = `@${n.name} quick link`;
        port.addEventListener("mouseenter", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(e, portTipHead, "Click or drag to another seat");
        });
        port.addEventListener("mousemove", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(e, portTipHead, "Click or drag to another seat");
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
          live().onInteractionChange(true);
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
            live().onInteractionChange(false);
            if (toSeat !== null && toSeat !== n.name) {
              const fxSvg = /** @type {SVGElement | null} */ (
                /** @type {unknown} */ (doc.getElementById("canvas-fx-layer"))
              );
              emitTargetRipple(fxSvg, lay, toSeat, "blue");
              live().onPortConnect(n.name, toSeat);
            } else if (maxDist <= 6) {
              live().onPortClick?.(n.name, port);
            }
          };

          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
          window.addEventListener("pointercancel", onUp);
        });
        ng.append(port);
      }

      bindDraggable(ng, {
        offsetKey: n.name,
        multiSelectable: true,
        leadBox: n,
        ...(!n.isHub && !n.isForeign ? { seatName: n.name } : {}),
        onClick: (upEv) => {
          hideTip();
          if (isPerm) {
            live().onSelectPermActor(n.name);
            return;
          }
          if (upEv.shiftKey) live().onToggleNodeSelect(n.name);
          else live().onSelectSeat(n.name);
        },
      });

      // Read-only rule status badge on peer seat corner in Blueprint Rules View
      if (showPeerRuleHints && !editActorSeats.includes(n.name)) {
        const peerRel = editRelForTarget(n.name);
        const peerPartial = peerRel !== null && peerRel.effect === "partial";
        const peerBlocked =
          peerRel === null || peerRel.effect === "deny" || peerRel.effect === "isolated";
        const peerStateCls = peerPartial ? "is-partial" : peerBlocked ? "is-blocked" : "is-allowed";
        const rTipHead = peerPartial
          ? `${peerRel.allowedCount} of ${peerRel.total} seats may · → @${n.name}`
          : peerBlocked
            ? `Blocked · → @${n.name}`
            : `Allowed (${peerRel?.maxDeliver ?? "turn"}) · → @${n.name}`;
        const rTipSub = ctx.permReadOnly
          ? `${peerRel?.ruleSource ?? "No direct route"} · only the line owner can change rules`
          : `${peerRel?.ruleSource ?? "No direct route"} · click for how to change rules`;
        const rbx = n.x + n.w - 4;
        const rby = n.y + 4;
        const rbg = svgEl(doc, "g", {
          class: `t-seat-rule-btn ${peerStateCls}`,
          "data-seat-rule-hint": n.name,
          "data-perm-effect": peerRel?.effect ?? "isolated",
          "aria-label": rTipHead,
        });
        if (peerPartial) {
          const ratioTxt = `${peerRel.allowedCount}/${peerRel.total}`;
          const rw = Math.max(26, ratioTxt.length * 6 + 10);
          rbg.append(
            svgEl(doc, "rect", {
              x: rbx - rw / 2,
              y: rby - 9,
              width: rw,
              height: 18,
              rx: 9,
              class: "t-rule-btn-bg",
            }),
          );
          const rt = svgEl(doc, "text", {
            x: rbx,
            y: rby + 3.2,
            "text-anchor": "middle",
            class: "t-rule-btn-ratio",
          });
          rt.textContent = ratioTxt;
          rbg.append(rt);
        } else {
          rbg.append(svgEl(doc, "circle", { cx: rbx, cy: rby, r: 9, class: "t-rule-btn-bg" }));
          appendSvgIcon(
            doc,
            rbg,
            peerBlocked ? "ban" : "arrow-right",
            rbx - 5.5,
            rby - 5.5,
            11,
            "t-rule-btn-ic",
          );
        }
        rbg.addEventListener("pointerdown", (ev) => ev.stopPropagation());
        rbg.addEventListener("click", (ev) => {
          ev.stopPropagation();
          hideTip();
          live().onInspectRuleAction?.([...editActorSeats], n.name);
        });
        rbg.addEventListener("mouseenter", (ev) => {
          ev.stopPropagation();
          showTip(ev, rTipHead, rTipSub);
        });
        rbg.addEventListener("mousemove", (ev) => {
          ev.stopPropagation();
          showTip(ev, rTipHead, rTipSub);
        });
        rbg.addEventListener("mouseleave", hideTip);
        ng.append(rbg);
      }

      let nodeTipHead = "";
      let nodeTipSub = "";
      if (isPerm && (permMatrix !== null || editActorSeats.length > 0)) {
        const isGroupSelection = editActorSeats.length > 0 && ctx.permActor !== editActorSeats[0];
        if (ctx.permActor === n.name && permMatrix !== null) {
          nodeTipHead = `Permission actor · @${n.name}`;
          nodeTipSub = `Allow ${permMatrix.allowCount} · deny ${permMatrix.denyCount} · isolated ${permMatrix.isolatedCount}`;
        } else if (isGroupSelection && editActorSeats.includes(n.name)) {
          nodeTipHead = `Selected group seat · @${n.name}`;
          nodeTipSub = `Part of ${editActorSeats.length} selected seats · click to inspect @${n.name} alone`;
        } else {
          const rel =
            editActorSeats.length > 0
              ? editRelForTarget(n.name)
              : (permMatrix?.outgoing.get(n.name) ?? null);
          nodeTipHead = `@${n.name} · ${formatPermRelationSummary(rel)}`;
          nodeTipSub = `${rel?.ruleSource ?? "No direct route"} · click to inspect @${n.name}`;
        }
      } else {
        const waitTxt = typeof n.obj["waiting_for"] === "string" ? n.obj["waiting_for"] : "";
        const hostTxt = n.isBlackbox
          ? "hidden"
          : typeof n.obj["host"] === "string" && n.obj["host"] !== ""
            ? n.obj["host"]
            : "unknown host";
        const devTxt = n.isBlackbox
          ? "device hidden (§6.2)"
          : isElsewhereUnnamed(n.obj)
            ? ANOTHER_COMPUTER
            : (n.device ?? ctx.localDevice);
        const headLabel = !n.isBlackbox
          ? formatSeatHeading(n.obj, n.name, ctx.localDevice)
          : `@${n.name}`;
        const aboutSnippet =
          !n.isBlackbox && seatInfo?.about ? `${clip(seatInfo.about, 110)} · ` : "";
        const stepTxt = steps?.current ? ` · step: ${steps.current}` : "";
        const ownerPrefix = lay.team ? `${ownerTooltipTag} · ` : "";
        const closedTip =
          seatClosed !== null
            ? `${formatSeatClosedTooltip(seatClosed, n.isForeign, Date.now(), seatElsewhere)} · `
            : "";
        const ctxTail =
          !n.isBlackbox && ctxRead !== null ? ` · context: ${ctxRead.detailLabel}` : "";
        if (rb !== null) {
          nodeTipHead =
            unaskedOpen !== null
              ? `${headLabel} · ${rb.badge} · No ask`
              : `${headLabel} · ${rb.badge}`;
          const baseRb = waitTxt
            ? `${closedTip}${ownerPrefix}${waitTxt} — ${rb.fullText}`
            : `${closedTip}${ownerPrefix}${rb.fullText}`;
          nodeTipSub =
            (unaskedOpen !== null ? `${baseRb} — ${unaskedOpen.fullText}` : baseRb) + ctxTail;
        } else if (unaskedOpen !== null) {
          nodeTipHead = `${headLabel} · Open, runs unasked`;
          nodeTipSub =
            (waitTxt
              ? `${closedTip}${ownerPrefix}${waitTxt} — ${unaskedOpen.fullText}`
              : `${closedTip}${ownerPrefix}${unaskedOpen.fullText}`) + ctxTail;
        } else {
          nodeTipHead = `${headLabel} · ${seatStateLabel(n.obj, st)}`;
          const openTail =
            openExp !== null
              ? ` · Open to ${openExp.namesText}${
                  openExp.asks === "host_decides"
                    ? " (host decides when to ask)"
                    : openExp.asks === "unknown"
                      ? " (asking not known)"
                      : openExp.mode !== null
                        ? ` (mode: ${openExp.mode})`
                        : ""
                }`
              : "";
          nodeTipSub =
            (waitTxt
              ? `${closedTip}${ownerPrefix}${waitTxt}`
              : `${closedTip}${ownerPrefix}${aboutSnippet}${hostTxt} · ${devTxt}${stepTxt}`) +
            ctxTail +
            openTail;
        }
      }

      ng.addEventListener("mouseenter", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        hoveredSeatViaEdge = null;
        setHoverSeatFocus(n.name);
        showTip(e, nodeTipHead, nodeTipSub);
      });
      ng.addEventListener("mousemove", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        showTip(e, nodeTipHead, nodeTipSub);
      });
      ng.addEventListener("mouseleave", (e) => {
        const relEl = /** @type {Element | null} */ (e.relatedTarget);
        const relFlame = relEl?.closest?.(".t-rescue-flame");
        if (
          relFlame !== null &&
          relFlame !== undefined &&
          relFlame.getAttribute("data-ephemeral-seat") === n.name
        ) {
          return;
        }
        const relPair = relEl?.closest?.(".t-pair-group");
        if (
          relPair !== null &&
          relPair !== undefined &&
          (relPair.getAttribute("data-seat-a") === n.name ||
            relPair.getAttribute("data-seat-b") === n.name ||
            relPair.getAttribute("data-to") === n.name)
        ) {
          hoveredSeatViaEdge = n.name;
          return;
        }
        hoveredSeatViaEdge = null;
        setHoverSeatFocus(null);
        hideTip();
      });
      nodeGroupRefs.set(n.name, { el: ng, x: n.x, y: n.y });
      svg.append(ng);
      if (rescueBadge !== null) {
        rescueBadgeRefs.set(n.name, { el: rescueBadge, x: n.x, y: n.y });
        svg.append(rescueBadge);
      }
    }

    // Dashed multi-selection bounding box around selected board items.
    if (!isPerm && ctx.selectedNodes.size > 0) {
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const n of lay.nodes) {
        if (!ctx.selectedNodes.has(n.name)) continue;
        minX = Math.min(minX, n.x);
        minY = Math.min(minY, n.y);
        maxX = Math.max(maxX, n.x + n.w);
        maxY = Math.max(maxY, n.y + n.h);
      }
      for (const s of lay.sources) {
        if (!ctx.selectedNodes.has(`src:${s.name}`)) continue;
        minX = Math.min(minX, s.x);
        minY = Math.min(minY, s.y);
        maxX = Math.max(maxX, s.x + s.w);
        maxY = Math.max(maxY, s.y + s.h);
      }
      for (const p of lay.pools) {
        if (!ctx.selectedNodes.has(`pool:${p.key}`)) continue;
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x + p.w);
        maxY = Math.max(maxY, p.y + p.h);
      }
      if (ctx.selectedNodes.has("op:you")) {
        minX = Math.min(minX, lay.operator.x);
        minY = Math.min(minY, lay.operator.y);
        maxX = Math.max(maxX, lay.operator.x + lay.operator.w);
        maxY = Math.max(maxY, lay.operator.y + lay.operator.h);
      }
      for (const fop of lay.foreignOperators ?? []) {
        if (!ctx.selectedNodes.has(`fop:${fop.user}`)) continue;
        minX = Math.min(minX, fop.x);
        minY = Math.min(minY, fop.y);
        maxX = Math.max(maxX, fop.x + fop.w);
        maxY = Math.max(maxY, fop.y + fop.h);
      }
      if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
        const pad = 10;
        const bx = minX - pad;
        const by = minY - pad;
        const bw = maxX - minX + pad * 2;
        const bh = maxY - minY + pad * 2;
        const selG = svgEl(doc, "g", { class: "t-sel-group-layer" });
        const boxEl = svgEl(doc, "rect", {
          x: bx,
          y: by,
          width: bw,
          height: bh,
          rx: 14,
          class: "t-sel-group-box",
        });
        selG.append(boxEl);
        /** @type {[number, number][]} */
        const handles = [
          [bx - 3, by - 3],
          [bx + bw - 3, by - 3],
          [bx - 3, by + bh - 3],
          [bx + bw - 3, by + bh - 3],
        ];
        /** @type {SVGElement[]} */
        const handleEls = [];
        for (const [hx, hy] of handles) {
          const hEl = svgEl(doc, "rect", {
            x: hx,
            y: hy,
            width: 6,
            height: 6,
            rx: 2,
            class: "t-sel-handle",
          });
          handleEls.push(hEl);
          selG.append(hEl);
        }
        selGroupRef = { boxEl, handleEls };
        svg.append(selG);
      }
    }

    const sgLayer = svgEl(doc, "g", { class: "t-layer-guides" });
    for (let gi = 0; gi < 2; gi++) {
      const gl = snapGuides[gi];
      const gLine = svgEl(doc, "line", {
        x1: gl?.x1 ?? 0,
        y1: gl?.y1 ?? 0,
        x2: gl?.x2 ?? 0,
        y2: gl?.y2 ?? 0,
        class: "t-snap-guide",
        ...(gl === undefined ? { hidden: "" } : {}),
      });
      guideLineEls.push(gLine);
      sgLayer.append(gLine);
    }
    svg.append(sgLayer);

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
    renderCanvasMiniMap(doc, minimapEl, lay, viewportEl, live().getCamera(), live().onPanToSvg);
    return lay;
  };

  const lay = mountLiveSvg([]);
  syncHudChrome(lay, ctxRef);
  TERRITORY_RENDER_CACHE.set(graphHost, { sig, lay, ctxRef });
  return lay;
}
