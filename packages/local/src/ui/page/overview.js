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
  launchSignalPulse,
  markSeats,
  playSvgFlip,
  prefersReducedMotion,
  SEAT_STATE_TEXT,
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

import {
  appendSvgPeekingAvatar,
  createAvatarMedallion,
  getAvatarRevision,
  getSeatAvatar,
} from "./avatars.js";
import { renderCanvasMiniMap } from "./canvas-camera.js";
import {
  emitTargetRipple,
  intakeWedgePoints,
  octagonPoints,
  SEAT_STATE_TEXT,
  svgEl,
  te,
} from "./canvas-shared.js";
import { describeReplyBlocked } from "./capabilities.js";
import {
  clip,
  contextHealth,
  formatSeatHeading,
  seatBackground,
  seatDisplayInfo,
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
import { quoted, visible } from "./text.js";
import {
  accountQuotaPools,
  activeFlowEdges,
  descendants,
  evaluatePermissions,
  formatWildcardTagTitle,
  openGates,
  rootOf,
} from "./threads.js";

/**
 * @type {WeakMap<HTMLElement, {
 *   sig: string,
 *   lay: import("./graph.js").TerritoryLayout,
 *   setHover: ((seatName: string | null) => void) | null,
 * }>}
 */
const TERRITORY_RENDER_CACHE = new WeakMap();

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
 *   swimlaneEl?: HTMLElement | null,
 *   stageEl?: HTMLElement | null,
 *   clearFocusBtn: HTMLButtonElement,
 *   resetPosBtn: HTMLButtonElement,
 *   objects: Map<string, Record<string, unknown>>,
 *   line?: string | null,
 *   rules: Record<string, unknown> | null,
 *   messages: Map<string, import("./threads.js").Envelope>,
 *   threads: Map<string, import("./threads.js").Thread>,
 *   seenPairs: Set<string>,
 *   sent?: Iterable<{ from: string, to: string, ts: number }>,
 *   localDevice: string,
 *   me: string,
 *   localAccounts?: readonly Record<string, unknown>[],
 *   lens: "flow" | "perm",
 *   permActor: string,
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
 *   onInspectAirlock: (gate: { fromUser: string, toUser: string, maxDeliver: string, seats: string[] }) => void,
 *   onToggleNodeSelect: (key: string) => void,
 *   onPortConnect: (fromSeat: string, toSeat: string) => void,
 *   onPortClick?: (seat: string, triggerEl?: Element | null) => void,
 *   onTogglePool: (poolKey: string) => void,
 *   onCollapseAllPools?: () => void,
 *   onToggleCollabVis: (user: string) => void,
 *   onHoverAccount: (acctId: string | null) => void,
 *   onClickAccount: (acctId: string) => void,
 * }} ctx
 * @returns {import("./graph.js").TerritoryLayout}
 */
export function renderTerritoryCanvas(ctx) {
  const {
    doc,
    graphHost,
    viewportEl,
    minimapEl,
    tooltipEl,
    metaEl,
    accountRailEl,
    lineBadgesEl,
    swimlaneEl = null,
    stageEl = null,
  } = ctx;
  const isPerm = ctx.lens === "perm";
  /** @type {((seatName: string | null) => void) | null} */
  let activeSetHover = null;

  /**
   * Renders or hides the Docked Left Vertical "Needs You" Swimlane beside the spatial canvas.
   * @param {import("./graph.js").TerritoryLayout} lay
   */
  const syncAttentionSwimlane = (lay) => {
    if (swimlaneEl === null) return;
    const lane = !isPerm ? lay.attentionLane : null;
    if (lane === null || lane.items.length === 0) {
      swimlaneEl.hidden = true;
      swimlaneEl.replaceChildren();
      stageEl?.classList.remove("has-attn-lane");
      return;
    }
    const hasBad = lane.items.some((x) => x.reason === "failed" || x.reason === "critical");
    const head = doc.createElement("div");
    head.className = "attn-head";
    const dot = doc.createElement("span");
    dot.className = hasBad ? "attn-dot is-bad" : "attn-dot";
    head.append(
      dot,
      te(doc, "span", "Needs you", { className: "attn-title" }),
      te(doc, "span", String(lane.count), { className: "attn-cnt" }),
      te(doc, "span", "returns when clear", { className: "attn-hint" }),
    );

    const rail = doc.createElement("div");
    rail.className = "attn-rail";
    for (const item of lane.items) {
      const card = doc.createElement("button");
      card.type = "button";
      card.className = `attn-card is-${item.reason}${ctx.selectedSeat === item.seat ? " is-hi" : ""}`;
      card.setAttribute("data-seat", item.seat);

      const topRow = doc.createElement("div");
      topRow.className = "attn-card-top";
      const seatObj = ctx.objects.get(item.seat);
      const starRule = /** @type {{ hub?: unknown } | undefined} */ (ctx.rules?.["star"]);
      const isHubSeat = typeof starRule?.hub === "string" && starRule.hub === item.seat;
      const attState =
        item.reason === "failed"
          ? "failed"
          : item.reason === "blocked" || item.reason === "ask"
            ? "blocked"
            : stateClass(seatObj?.["state"]);
      const avCfg = getSeatAvatar(item.seat, {
        line: ctx.line ?? null,
        title: item.title,
        isHub: isHubSeat,
      });
      const avEl = createAvatarMedallion(doc, avCfg, {
        size: 24,
        state: attState,
        interactive: ctx.onCustomizeAvatar !== undefined,
        title: `${item.title} · click to customize avatar`,
      });
      if (ctx.onCustomizeAvatar !== undefined) {
        avEl.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ctx.onCustomizeAvatar?.(item.seat, avEl);
        });
      }
      const tagText =
        item.reason === "failed"
          ? "fail"
          : item.reason === "blocked"
            ? item.priority
            : item.reason === "ask"
              ? "waiting"
              : item.pct !== null
                ? `${item.pct}%`
                : "high";
      topRow.append(
        avEl,
        te(doc, "span", item.title, { className: "attn-card-name" }),
        ...(tagText !== null && tagText !== ""
          ? [te(doc, "span", tagText, { className: "attn-tag" })]
          : []),
      );
      card.append(topRow, te(doc, "div", clip(item.subtitle, 76), { className: "attn-card-sub" }));

      if (item.pct !== null && (item.healthTier === "critical" || item.healthTier === "warm")) {
        const bar = doc.createElement("span");
        bar.className = `attn-card-bar is-${item.healthTier}`;
        const fill = doc.createElement("i");
        fill.style.width = `${Math.min(100, Math.max(8, item.pct))}%`;
        bar.append(fill);
        card.append(bar);
      }

      card.addEventListener("mouseenter", () => activeSetHover?.(item.seat));
      card.addEventListener("mouseleave", () => activeSetHover?.(null));
      card.addEventListener("focus", () => activeSetHover?.(item.seat));
      card.addEventListener("blur", () => activeSetHover?.(null));
      card.addEventListener("click", (ev) => {
        ev.stopPropagation();
        ctx.onSelectSeat(item.seat);
      });
      rail.append(card);
    }

    swimlaneEl.replaceChildren(head, rail);
    swimlaneEl.hidden = false;
    stageEl?.classList.add("has-attn-lane");
  };

  const vpW = Math.max(820, Math.round(viewportEl.clientWidth - 24));
  if (typeof ctx.renderRev === "string" && ctx.renderRev !== "") {
    const sig = [
      ctx.renderRev,
      getAvatarRevision(),
      vpW,
      ctx.lens,
      ctx.permActor,
      ctx.permDryTarget ?? "",
      ctx.permDryVerdict ?? "",
      ctx.showRules ? 1 : 0,
      ctx.activeOnly ? 1 : 0,
      ctx.selectedSeat ?? "",
      [...ctx.selectedNodes].sort().join(","),
      ctx.highlightedThread ?? "",
      ctx.highlightAccount ?? "",
      [...ctx.expandedPools].sort().join(","),
      [...ctx.collabVisibility.entries()]
        .map(([k, v]) => `${k}:${v}`)
        .sort()
        .join(","),
      [...ctx.nodeOffsets.entries()]
        .map(([k, v]) => `${k}:${Math.round(v.dx)},${Math.round(v.dy)}`)
        .sort()
        .join(","),
      ctx.primarySeats ? [...ctx.primarySeats].sort().join(",") : "",
      ctx.wildcardDevices instanceof Map
        ? [...ctx.wildcardDevices.entries()]
            .map(([k, v]) => `${k}:${v.join("+")}`)
            .sort()
            .join(",")
        : ctx.wildcardDevices
          ? [...ctx.wildcardDevices].sort().join(",")
          : "",
      [...ctx.objects.values()]
        .filter((o) => "instance" in o)
        .map(
          (o) =>
            `${String(o["seat"] ?? "")}:${String(o["title"] ?? "")}:${String(o["title_by"] ?? "")}:${String(o["about"] ?? "")}:${String(o["about_by"] ?? "")}:${String(o["session_name"] ?? "")}:${String(o["reply_blocked"] ?? "")}`,
        )
        .sort()
        .join(";"),
      Array.isArray(ctx.localAccounts)
        ? ctx.localAccounts
            .map((a) => {
              const q = /** @type {Record<string, unknown> | undefined} */ (a["quota"]);
              const wins = Array.isArray(q?.["windows"])
                ? q["windows"].map((w) => String(w?.["used_percent"] ?? "")).join("/")
                : "";
              return `${String(a["account_ref"] ?? a["config_dir"] ?? "")}:${String(a["account_label"] ?? "")}:${String(a["device_name"] ?? "")}:${String(q?.["state"] ?? "")}:${String(q?.["observed_at"] ?? q?.["since"] ?? "")}:${wins}`;
            })
            .join(",")
        : "",
    ].join("|");
    const hit = TERRITORY_RENDER_CACHE.get(graphHost);
    if (hit !== undefined && hit.sig === sig && graphHost.firstChild !== null) {
      activeSetHover = hit.setHover;
      syncAttentionSwimlane(hit.lay);
      return hit.lay;
    }
    graphHost.dataset["pendingSig"] = sig;
  }
  tooltipEl.hidden = true;
  if (viewportEl.dataset["tipWired"] !== "1") {
    viewportEl.dataset["tipWired"] = "1";
    viewportEl.addEventListener("mouseleave", () => {
      tooltipEl.hidden = true;
    });
  }
  const allObjs = [...ctx.objects.values()];
  const seats = allObjs.filter((o) => "instance" in o);
  const gates = openGates(ctx.rules, allObjs, ctx.me);
  const flowEdges = activeFlowEdges(
    ctx.messages.values(),
    ctx.threads,
    ctx.highlightedThread,
    ctx.objects,
    ctx.me,
    ctx.localDevice,
    { sent: ctx.sent ?? [] },
  );
  const acctPools = accountQuotaPools(allObjs, ctx.me, ctx.localAccounts);
  const permMatrix = isPerm
    ? evaluatePermissions(ctx.rules, ctx.objects, ctx.me, ctx.permActor)
    : null;

  /** @type {Set<string> | null} */
  let hiSeats = null;
  if (!isPerm && ctx.highlightedThread !== null && ctx.threads.has(ctx.highlightedThread)) {
    const rId = rootOf(ctx.threads, ctx.highlightedThread);
    const tree = [ctx.threads.get(rId), ...descendants(ctx.threads, rId).map((d) => d.thread)];
    hiSeats = new Set();
    for (const th of tree) {
      if (th === undefined) continue;
      for (const p of th.participants) hiSeats.add(p);
    }
  } else if (!isPerm && ctx.highlightAccount !== null) {
    const pool = acctPools.find((p) => p.id === ctx.highlightAccount);
    if (pool !== undefined) hiSeats = new Set(pool.seats);
  }

  ctx.clearFocusBtn.hidden =
    ctx.highlightedThread === null && ctx.highlightAccount === null && !ctx.activeOnly;
  ctx.resetPosBtn.hidden = ctx.nodeOffsets.size === 0;

  const computeLayout = () =>
    territoryLayout({
      objects: allObjs,
      rules: ctx.rules,
      localDevice: ctx.localDevice,
      me: ctx.me,
      width: vpW,
      seenPairs: ctx.seenPairs,
      expandedPools: ctx.expandedPools,
      collabVisibility: ctx.collabVisibility,
      openGatesList: gates,
      flowEdges,
      nodeOffsets: ctx.nodeOffsets,
    });

  /** @param {MouseEvent} e @param {string} title @param {string} sub */
  const showTip = (e, title, sub) => {
    const r = viewportEl.getBoundingClientRect();
    tooltipEl.replaceChildren(
      te(doc, "div", title, { className: "tt-head" }),
      te(doc, "div", sub, { className: "tt-sub" }),
    );
    tooltipEl.hidden = false;
    const tw = tooltipEl.offsetWidth || 200;
    const th = tooltipEl.offsetHeight || 48;
    const x = Math.min(Math.max(8, e.clientX - r.left + 12), Math.max(8, r.width - tw - 12));
    const y = Math.min(Math.max(8, e.clientY - r.top + 12), Math.max(8, r.height - th - 12));
    tooltipEl.style.left = `${x}px`;
    tooltipEl.style.top = `${y}px`;
  };
  const hideTip = () => {
    tooltipEl.hidden = true;
  };

  /**
   * Builds and mounts the live Territory SVG + MiniMap at 60fps.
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
      class: ctx.showRules && !isPerm ? "t-svg" : "t-svg t-rules-hidden",
      role: "img",
      "aria-label": isPerm ? "batolin permission lens canvas" : "batolin board canvas",
    });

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
        const { left: svgLeft, top: svgTop, scaleX, scaleY } = getSvgScale();
        const keys =
          cfg.multiSelectable && ctx.selectedNodes.has(cfg.offsetKey) && ctx.selectedNodes.size > 1
            ? [...ctx.selectedNodes]
            : [cfg.offsetKey];
        const starts = keys.map((k) => {
          const prev = ctx.nodeOffsets.get(k);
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
            ctx.onInteractionChange(true);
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
            ctx.nodeOffsets.set(st.key, {
              dx: Math.round(st.dx + ddx),
              dy: Math.round(st.dy + ddy),
            });
          }
          pendingGuides = guides;
          ctx.resetPosBtn.hidden = false;

          if (rafId === 0) {
            rafId = requestAnimationFrame(() => {
              rafId = 0;
              const dragFocus =
                cfg.seatName ??
                (lay.nodes.some((nd) => nd.name === cfg.offsetKey) ? cfg.offsetKey : null);
              mountLiveSvg(pendingGuides, dragFocus);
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
            ctx.onInteractionChange(false);
            const finalLay = mountLiveSvg([]);
            ctx.onOffsetsChanged(finalLay);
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

    /** @param {string} id @param {string} fill */
    const mkArrow = (id, fill) => {
      const m = svgEl(doc, "marker", {
        id,
        viewBox: "0 0 8 8",
        refX: 6.5,
        refY: 4,
        markerWidth: 5.5,
        markerHeight: 5.5,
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
    svg.append(defs);

    // 1. Cross-User Territories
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
      lbl.textContent = visible(z.isForeign ? `@${z.user}` : `${z.user} · local`);
      g.append(lbl);

      if (z.isForeign) {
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
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onToggleCollabVis(z.user);
        });
        btn.addEventListener("mousemove", (e) =>
          showTip(
            e,
            isTrans ? `Transparent · @${z.user}` : `§6.2 private · @${z.user}`,
            isTrans
              ? `Showing explicitly shared device groups and active steps (credentials/accounts stay private). Click to return to private view.`
              : `Private by default: hides remote device names and private accounts, showing only open seat state.`,
          ),
        );
        btn.addEventListener("mouseleave", hideTip);
        g.append(btn);
      }
      svg.append(g);
    }

    // 2. Curved Translucent Cross-User Security Membrane (replaces flat flowchart divider!)
    if (lay.divider !== null) {
      const { x: dx, y1, y2 } = lay.divider;
      const my = (y1 + y2) / 2;
      const curveD = `M ${dx} ${y1} C ${dx - 16} ${(y1 + my) / 2} ${dx + 16} ${(my + y2) / 2} ${dx} ${y2}`;
      const dg = svgEl(doc, "g", { class: "t-trust-axis" });
      dg.append(svgEl(doc, "path", { d: curveD, class: "t-membrane-band" }));
      dg.append(svgEl(doc, "path", { d: curveD, class: "t-membrane-line" }));
      const dl = svgEl(doc, "text", {
        x: dx,
        y: y1 - 8,
        "text-anchor": "middle",
        class: "t-divider-lbl",
      });
      dl.textContent = "§6.2 ZERO-TRUST MEMBRANE";
      dg.append(dl);
      svg.append(dg);
    }

    // 3. Hardware Enclosures (Draggable translucent hardware bays)
    for (const enc of lay.enclosures) {
      const eg = svgEl(doc, "g", { class: "t-encl-group", "data-encl": enc.name });
      const cls = `t-encl${enc.local ? " is-local" : ""}${enc.asleep ? " is-asleep" : ""}`;
      eg.append(
        svgEl(doc, "rect", { x: enc.x, y: enc.y, width: enc.w, height: enc.h, rx: 10, class: cls }),
      );
      if (enc.asleep) {
        eg.append(
          svgEl(doc, "rect", {
            x: enc.x,
            y: enc.y,
            width: enc.w,
            height: enc.h,
            rx: 10,
            fill: "url(#bat-hatch)",
          }),
        );
      }
      eg.append(
        svgEl(doc, "rect", {
          x: enc.x + 10,
          y: enc.y,
          width: enc.w - 20,
          height: 2.5,
          rx: 1.5,
          class: `t-encl-bar${enc.local ? " is-local" : ""}${enc.asleep ? " is-asleep" : ""}`,
        }),
      );
      /** @type {[number, number][]} */
      const corners = [
        [enc.x, enc.y],
        [enc.x + enc.w, enc.y],
        [enc.x, enc.y + enc.h],
        [enc.x + enc.w, enc.y + enc.h],
      ];
      for (const [cx, cy] of corners) {
        eg.append(
          svgEl(doc, "line", { x1: cx - 3, y1: cy, x2: cx + 3, y2: cy, class: "t-encl-tick" }),
        );
        eg.append(
          svgEl(doc, "line", { x1: cx, y1: cy - 3, x2: cx, y2: cy + 3, class: "t-encl-tick" }),
        );
      }
      appendSvgIcon(doc, eg, deviceIconName(enc.name), enc.x + 11, enc.y + 10, 12, "t-encl-ic");
      const dn = svgEl(doc, "text", { x: enc.x + 27, y: enc.y + 20, class: "t-encl-name" });
      dn.textContent = visible(clip(enc.name, 18));
      eg.append(dn);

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
      if (wcTip !== null) {
        const tagGroup = svgEl(doc, "g", { class: "t-encl-wc-tip" });
        const say = svgEl(doc, "title", {});
        say.textContent = wcTip;
        tagGroup.append(say, tag);
        tagGroup.addEventListener("mouseenter", (ev) => showTip(ev, enc.name, wcTip));
        tagGroup.addEventListener("mouseleave", hideTip);
        eg.append(tagGroup);
      } else {
        eg.append(tag);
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
        addG.addEventListener("pointerdown", (ev) => ev.stopPropagation());
        addG.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ctx.onAddAgent?.({ device: enc.name, remote: !enc.local });
        });
        addG.addEventListener("mouseenter", (ev) =>
          showTip(ev, `New agent on ${enc.name}`, "Create a seat from a 0031 wildcard prefix"),
        );
        addG.addEventListener("mouseleave", hideTip);
        eg.append(addG);
      }

      bindDraggable(eg, {
        offsetKey: enc.key,
        multiSelectable: false,
        leadBox: enc,
        onClick: () => {},
      });
      svg.append(eg);
    }

    // 3b. Serene Empty-Line Canvas Card (when a line has 0 seats)
    if (lay.nodes.length === 0) {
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
          ctx.onImportSeats?.();
        });
        eg.append(b2);
      }
      svg.append(eg);
    }

    // 4. Static Rule Skeleton Layer + Operator Link
    const rulesLayer = svgEl(doc, "g", { class: "t-layer-rules" });
    for (const b of lay.busPaths) {
      rulesLayer.append(svgEl(doc, "path", { d: b.d, class: "t-bus" }));
    }
    if (!isPerm) {
      for (const r of lay.rulePaths) {
        const cls = `t-rule${r.kind === "deny" ? " is-deny" : r.kind === "manage" ? " is-manage" : ""}${r.used ? "" : " is-unused"}`;
        rulesLayer.append(
          svgEl(doc, "path", {
            d: r.d,
            class: cls,
            "data-from": r.from,
            "data-to": r.to,
          }),
        );
      }
      if (lay.operator.linkPath !== null) {
        rulesLayer.append(svgEl(doc, "path", { d: lay.operator.linkPath, class: "t-op-link" }));
      }
    }
    svg.append(rulesLayer);

    // 5. Flow Layer (Flow mode) OR Permission Governance X-Ray Layer (Permission Lens!)
    const flowLayer = svgEl(doc, "g", { class: "t-layer-flow" });
    const pillLayer = svgEl(doc, "g", { class: "t-layer-pills" });

    if (isPerm && permMatrix !== null) {
      const fromBox = lay.anchors.get(ctx.permActor);
      if (fromBox !== undefined) {
        const fcx = fromBox.x + fromBox.w / 2;
        const fcy = fromBox.y + fromBox.h / 2;
        let idx = 0;
        for (const [toName, rel] of permMatrix.outgoing) {
          if (rel.effect === "isolated") continue;
          const toBox = lay.anchors.get(toName);
          if (toBox === undefined || toBox === fromBox) continue;
          const tcx = toBox.x + toBox.w / 2;
          const tcy = toBox.y + toBox.h / 2;
          const dx = tcx - fcx;
          const dy = tcy - fcy;

          // Route cleanly from perimeter anchor points with gentle alternating curvature
          const horiz = Math.abs(dx) >= Math.abs(dy);
          const sx = horiz ? (dx >= 0 ? fromBox.x + fromBox.w : fromBox.x) : fcx;
          const sy = horiz ? fcy : dy >= 0 ? fromBox.y + fromBox.h : fromBox.y;
          const ex = horiz ? (dx >= 0 ? toBox.x : toBox.x + toBox.w) : tcx;
          const ey = horiz ? tcy : dy >= 0 ? toBox.y : toBox.y + toBox.h;
          const bend = (idx++ % 2 === 0 ? -1 : 1) * 22;
          const cx = Math.round((sx + ex) / 2 + (horiz ? 0 : bend));
          const cy = Math.round((sy + ey) / 2 + (horiz ? bend : 0));
          const d = `M ${Math.round(sx)} ${Math.round(sy)} Q ${cx} ${cy} ${Math.round(ex)} ${Math.round(ey)}`;

          const tierCls =
            rel.effect === "deny"
              ? "is-deny"
              : rel.maxDeliver === "passive"
                ? "is-passive"
                : rel.maxDeliver === "turn"
                  ? "is-turn"
                  : "is-now";
          const marker =
            rel.effect === "deny"
              ? "url(#arr-bad)"
              : rel.maxDeliver === "passive"
                ? "url(#arr-gold)"
                : rel.maxDeliver === "turn"
                  ? "url(#arr-ok)"
                  : "url(#arr-blue)";
          const isDryProbe =
            ctx.permDryTarget !== undefined &&
            ctx.permDryTarget === toName &&
            ctx.permDryVerdict !== undefined &&
            ctx.permDryVerdict !== null;
          const edgeCls = [
            "t-perm-edge",
            tierCls,
            ctx.permAnimateDraw ? "is-drawing" : "",
            isDryProbe ? `is-dry-probe probe-${ctx.permDryVerdict}` : "",
          ]
            .filter(Boolean)
            .join(" ");
          const edgeEl = svgEl(doc, "path", {
            d,
            class: edgeCls,
            pathLength: 100,
            "data-perm-to": toName,
            "marker-end": marker,
          });
          if (ctx.permAnimateDraw) {
            edgeEl.style.setProperty("--stagger", `${(idx - 1) * 24}ms`);
          }
          flowLayer.append(edgeEl);

          // Crisp governance tier badge staggered cleanly along the channel so sibling labels never stack!
          const tPos = horiz ? 0.44 + ((idx - 1) % 3) * 0.13 : 0.48;
          const invT = 1 - tPos;
          const mx = Math.round(invT * invT * sx + 2 * invT * tPos * cx + tPos * tPos * ex);
          const my = Math.round(invT * invT * sy + 2 * invT * tPos * cy + tPos * tPos * ey);
          const label =
            rel.effect === "deny"
              ? "✕ DENY"
              : rel.canManage
                ? `${rel.maxDeliver ?? "allow"} · ⚡`
                : (rel.maxDeliver ?? "allow");
          const bw = Math.max(38, label.length * 6.4 + 12);
          const bg = svgEl(doc, "g", {
            class: `t-perm-badge ${tierCls}${ctx.permAnimateDraw ? " is-drawing" : ""}`,
          });
          if (ctx.permAnimateDraw) {
            bg.style.setProperty("--stagger", `${(idx - 1) * 24 + 90}ms`);
          }
          bg.append(
            svgEl(doc, "rect", { x: mx - bw / 2, y: my - 9, width: bw, height: 18, rx: 9 }),
          );
          const bt = svgEl(doc, "text", { x: mx, y: my + 3, "text-anchor": "middle" });
          bt.textContent = label;
          bg.append(bt);
          bg.addEventListener("mousemove", (e) =>
            showTip(
              e,
              `${ctx.permActor === "__person__" ? "you" : `@${ctx.permActor}`} → @${toName}`,
              rel.ruleSource,
            ),
          );
          bg.addEventListener("mouseleave", hideTip);
          pillLayer.append(bg);
        }
      }
    } else {
      const hasThreadFocus = ctx.highlightedThread !== null;
      for (const fp of lay.flowPaths) {
        const isDim =
          (hasThreadFocus && !fp.highlighted) ||
          (ctx.highlightAccount !== null &&
            hiSeats !== null &&
            !hiSeats.has(fp.from) &&
            !hiSeats.has(fp.to));
        const quiet = fp.quietMs ?? null;
        const cls = [
          "t-flow",
          fp.conditional ? "is-cond" : "",
          fp.boundary === "cross_user"
            ? "is-cross-user"
            : fp.boundary === "cross_device"
              ? "is-cross-dev"
              : "",
          fp.live && !fp.conditional ? "is-live" : "",
          fp.highlighted ? "is-hi" : "",
          isDim ? "is-dim" : "",
          quiet !== null ? "is-quiet" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const showArrow = fp.highlighted || fp.conditional || fp.boundary === "cross_user";
        const marker = fp.conditional
          ? "url(#arr-indigo)"
          : fp.boundary === "cross_user"
            ? "url(#arr-gold)"
            : "url(#arr-blue)";
        const line = svgEl(doc, "path", {
          d: fp.d,
          class: cls,
          "data-from": fp.from,
          "data-to": fp.to,
          ...(showArrow ? { "marker-end": marker } : {}),
        });
        // The board is drawn anew all the time: how far it has faded goes by when that began. Not as
        // a `style` attribute, which the page's Content-Security-Policy drops.
        if (quiet !== null) {
          line.style.setProperty("animation-delay", `-${Math.round(quiet)}ms`);
        }
        flowLayer.append(line);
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
        gg.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onInspectAirlock(gate);
        });
        gg.addEventListener("mousemove", (e) =>
          showTip(
            e,
            `Cross-user gate · max ${gate.maxDeliver}`,
            `${gate.fromUser} ↔ ${gate.toUser} (${gate.seats.length} seats) · click for permission lens`,
          ),
        );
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
        if (isPerm) ctx.onSelectPermActor("__person__");
        else ctx.onClickOperator();
      },
    });
    opg.addEventListener("mousemove", (e) => {
      if (viewportEl.classList.contains("is-dragging-node")) return;
      showTip(
        e,
        `Operator · ${op.name} (you)`,
        isPerm ? "Inspect permissions as you" : "Operator node · click to open quick jump (⌘K)",
      );
    });
    opg.addEventListener("mouseleave", hideTip);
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
          if (upEv.shiftKey) ctx.onToggleNodeSelect(srcKey);
        },
      });
      sg.addEventListener("mousemove", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        const connLabel = off ? "not connected" : "connected";
        showTip(
          e,
          `${s.name} · ${connLabel}`,
          "A source: a script, a timer or a connector that sends messages here. Nothing can be sent to it.",
        );
      });
      sg.addEventListener("mouseleave", hideTip);
      svg.append(sg);
    }

    // 9. Wildcard Pool Modules — Radial Swarm Cluster (circular hive, NOT stacked rectangle!)
    for (const p of lay.pools) {
      const anyHi = hiSeats !== null && p.seats.some((s) => hiSeats.has(String(s["seat"])));
      const isDim = isPerm ? false : hiSeats !== null && !anyHi;
      const poolKey = `pool:${p.key}`;
      const isMulti = ctx.selectedNodes.has(poolKey);
      const pg = svgEl(doc, "g", {
        class: `t-pool${isDim ? " is-dim" : ""}${isMulti ? " is-multi-sel" : ""}`,
        "data-pool-key": p.key,
        "data-drag-key": poolKey,
      });
      const rCx = p.x + 30;
      const rCy = p.y + p.h / 2;
      // Capsule backing + circular swarm ring on left
      pg.append(
        svgEl(doc, "rect", {
          x: p.x + 14,
          y: p.y + 4,
          width: p.w - 14,
          height: p.h - 8,
          rx: 24,
          class: "t-pool-box",
        }),
      );
      pg.append(svgEl(doc, "circle", { cx: rCx, cy: rCy, r: 24, class: "t-pool-ring-outer" }));
      pg.append(svgEl(doc, "circle", { cx: rCx, cy: rCy, r: 19, class: "t-pool-ring" }));

      // Live orbiting dots inside the radial swarm ring!
      const dots = p.seats.slice(0, 8);
      dots.forEach((s, i) => {
        const a = (i / Math.max(1, dots.length)) * Math.PI * 2 - Math.PI / 2;
        const dx = rCx + Math.cos(a) * 11.5;
        const dy = rCy + Math.sin(a) * 11.5;
        pg.append(
          svgEl(doc, "circle", {
            cx: dx,
            cy: dy,
            r: 2.6,
            class: `t-dot-${stateClass(s["state"])}`,
          }),
        );
      });
      const cntTxt = svgEl(doc, "text", {
        x: rCx,
        y: rCy + 3.5,
        "text-anchor": "middle",
        class: "t-pool-title",
      });
      cntTxt.textContent = String(p.seats.length);
      pg.append(cntTxt);

      const pt = svgEl(doc, "text", { x: p.x + 58, y: p.y + 24, class: "t-pool-title" });
      pt.textContent = visible(p.prefix);
      pg.append(pt);

      const sub = svgEl(doc, "text", { x: p.x + 58, y: p.y + 40, class: "t-pool-cnt" });
      sub.textContent = `${p.working} busy · ${p.idle} idle · expand`;
      pg.append(sub);

      bindDraggable(pg, {
        offsetKey: poolKey,
        multiSelectable: true,
        leadBox: p,
        onClick: (upEv) => {
          hideTip();
          if (upEv.shiftKey) ctx.onToggleNodeSelect(poolKey);
          else ctx.onTogglePool(p.key);
        },
      });
      pg.addEventListener("mousemove", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        showTip(
          e,
          `${p.prefix} pool (${p.seats.length} seats)`,
          `${p.working} busy · ${p.idle} idle · ${p.stopped} stopped. Click to expand or drag to move.`,
        );
      });
      pg.addEventListener("mouseleave", hideTip);
      svg.append(pg);
    }

    // Zero-re-render hover & drag silk-filament focus:
    // Illuminates BOTH live message flows (.t-flow, animated gradient silk) AND static topology links
    // (.t-rule, soft solid tether) so EVERY managed seat shows its connection to Hub on hover or drag!
    /** @param {string | null} seatName */
    const setHoverSeatFocus = (seatName) => {
      if (isPerm) return;
      const active = seatName !== null;
      svg.classList.toggle("is-seat-hover", active);
      /** @type {Set<string>} */
      const peers = new Set();
      /** @type {Set<string>} */
      const activeFlowPairs = new Set();
      if (seatName !== null) peers.add(seatName);
      for (const fpEl of flowLayer.querySelectorAll(".t-flow[data-from]")) {
        const from = fpEl.getAttribute("data-from") ?? "";
        const to = fpEl.getAttribute("data-to") ?? "";
        const hit = seatName !== null && (from === seatName || to === seatName);
        fpEl.classList.toggle("is-hover-hi", hit);
        if (hit) {
          peers.add(from);
          peers.add(to);
          activeFlowPairs.add([from, to].sort().join("|"));
        }
      }
      /** @type {Set<string>} */
      const shownRulePairs = new Set();
      for (const rEl of rulesLayer.querySelectorAll(".t-rule[data-from]")) {
        const from = rEl.getAttribute("data-from") ?? "";
        const to = rEl.getAttribute("data-to") ?? "";
        const pairKey = [from, to].sort().join("|");
        const hit =
          seatName !== null &&
          (from === seatName || to === seatName) &&
          !activeFlowPairs.has(pairKey) &&
          !shownRulePairs.has(pairKey);
        rEl.classList.toggle("is-hover-hi", hit);
        if (hit) {
          peers.add(from);
          peers.add(to);
          shownRulePairs.add(pairKey);
        }
      }
      for (const nEl of svg.querySelectorAll(".t-node[data-seat]")) {
        const s = nEl.getAttribute("data-seat") ?? "";
        nEl.classList.toggle("is-hover-peer", seatName !== null && peers.has(s));
      }
      for (const gEl of svg.querySelectorAll(".t-ghost-slot[data-ghost-seat]")) {
        const s = gEl.getAttribute("data-ghost-seat") ?? "";
        gEl.classList.toggle("is-hi", seatName !== null && s === seatName);
      }
      if (swimlaneEl !== null) {
        for (const cEl of swimlaneEl.querySelectorAll(".attn-card[data-seat]")) {
          const s = cEl.getAttribute("data-seat") ?? "";
          cEl.classList.toggle("is-hi", seatName !== null && s === seatName);
        }
      }
    };
    activeSetHover = setHoverSeatFocus;

    // 9b. Recognizable Grey Seat Placeholders for seats currently standing in "Needs you" on the left
    if (lay.attentionGhosts.length > 0 && !isPerm) {
      const ghostLayer = svgEl(doc, "g", { class: "t-layer-ghosts" });
      let ghostClipIdx = 0;
      for (const gh of lay.attentionGhosts) {
        const reasonLabel = gh.reasonLabel || gh.reason;
        const gg = svgEl(doc, "g", {
          class: `t-ghost-slot is-${gh.reason}${ctx.selectedNodes.has(gh.seat) ? " is-multi-sel" : ""}`,
          "data-seat": gh.seat,
          "data-ghost-seat": gh.seat,
          tabindex: "0",
          role: "button",
          "aria-label": visible(
            `${gh.title} — in Needs you (${reasonLabel}). Click to go to its card on the left.`,
          ),
        });
        gg.append(
          svgEl(doc, "rect", {
            x: gh.x,
            y: gh.y,
            width: gh.w,
            height: gh.h,
            rx: 8,
            class: "t-ghost-box",
          }),
        );

        const cid = `bat-gclip-${ghostClipIdx++}`;
        const cp = svgEl(doc, "clipPath", { id: cid });
        cp.append(
          svgEl(doc, "rect", {
            x: gh.x + 3,
            y: gh.y + 2,
            width: Math.max(10, gh.w - 6),
            height: Math.max(10, gh.h - 4),
            rx: 6,
          }),
        );
        defs.append(cp);

        const inner = svgEl(doc, "g", {
          "clip-path": `url(#${cid})`,
          "pointer-events": "none",
        });
        const avPadY = 11;
        const avSize = Math.max(24, gh.h - avPadY * 2);
        const avX = gh.x + 8;
        const avY = gh.y + avPadY;
        const textLeft = avX + avSize + 7;
        const avWrap = svgEl(doc, "g", { class: "t-ghost-avatar" });
        const avCfg = getSeatAvatar(gh.seat, {
          line: ctx.line ?? null,
          title: gh.title,
          isHub: false,
        });
        appendSvgPeekingAvatar(doc, avWrap, avCfg, {
          x: avX,
          y: avY,
          w: avSize,
          h: avSize,
          rx: 6,
          state: gh.reason === "failed" ? "failed" : "blocked",
          seat: gh.seat,
        });
        inner.append(avWrap);

        const hostKey = hostIconName(typeof gh.obj?.["host"] === "string" ? gh.obj["host"] : null);
        appendSvgIcon(doc, inner, hostKey, gh.x + gh.w - 21, gh.y + 11, 12, "t-ghost-ic");

        const gn = svgEl(doc, "text", {
          x: textLeft,
          y: gh.y + 22,
          class: "t-ghost-name",
        });
        gn.textContent = visible(clip(gh.title, 11));
        const gt = svgEl(doc, "text", {
          x: textLeft,
          y: gh.y + 39,
          class: "t-ghost-lbl",
        });
        gt.textContent = visible(`← Needs you · ${reasonLabel}`);
        inner.append(gn, gt);
        gg.append(inner);

        const jumpToLeftCard = () => {
          hideTip();
          if (swimlaneEl !== null) {
            for (const cEl of swimlaneEl.querySelectorAll(".attn-card[data-seat]")) {
              if (cEl.getAttribute("data-seat") === gh.seat) {
                const btn = /** @type {HTMLElement} */ (cEl);
                btn.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
                btn.classList.remove("is-jump-target");
                void btn.offsetWidth;
                btn.classList.add("is-jump-target");
                btn.focus?.();
                setHoverSeatFocus(gh.seat);
                return;
              }
            }
          }
          ctx.onSelectSeat(gh.seat);
        };

        gg.addEventListener("mouseenter", () => setHoverSeatFocus(gh.seat));
        gg.addEventListener("mouseleave", () => {
          setHoverSeatFocus(null);
          hideTip();
        });
        gg.addEventListener("focus", () => setHoverSeatFocus(gh.seat));
        gg.addEventListener("blur", () => {
          setHoverSeatFocus(null);
          hideTip();
        });
        gg.addEventListener("mousemove", (e) => {
          showTip(
            e,
            `${gh.title} · ← Needs you (${reasonLabel})`,
            `${clip(gh.subtitle || reasonLabel, 96)} · Click to go to its card on the left`,
          );
        });
        gg.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
        });
        gg.addEventListener("click", (e) => {
          e.stopPropagation();
          jumpToLeftCard();
        });
        gg.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            jumpToLeftCard();
          }
        });
        ghostLayer.append(gg);
      }
      svg.append(ghostLayer);
    }

    // 10. Hub Command Core (Octagonal Nucleus) & Seat Pods (Tactile Capsules)
    let nodeClipIdx = 0;
    for (const n of lay.nodes) {
      if (n.elevated && !isPerm) continue;
      const st = stateClass(n.obj["state"]);
      const isSel = ctx.selectedSeat === n.name;
      const isMulti = ctx.selectedNodes.has(n.name);
      const isHi = hiSeats?.has(n.name) ?? false;
      const activePass =
        !ctx.activeOnly || st === "working" || st === "blocked" || st === "failed" || n.isHub;

      // Permission Lens role classes
      let permCls = "";
      let showManageRing = false;
      if (isPerm && permMatrix !== null) {
        if (ctx.permActor === n.name) permCls = "perm-actor";
        else {
          const rel = permMatrix.outgoing.get(n.name);
          if (rel === undefined || rel.effect === "isolated") permCls = "perm-isolated";
          else if (rel.effect === "deny") permCls = "perm-deny";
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

      const ng = svgEl(doc, "g", {
        class: [
          "t-node",
          `st-${st}`,
          n.isHub ? "is-hub" : "",
          n.elevated ? "is-elevated" : "",
          n.isBlackbox ? "is-blackbox" : "",
          isEphemeral ? "is-ephemeral" : "",
          rb !== null ? "is-reply-blocked" : "",
          rb?.passesByItself ? "is-reply-pending" : "",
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
        ...(rb !== null ? { "data-reply-blocked": rb.reason } : {}),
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
            const cid = `bat-nclip-${nodeClipIdx++}`;
            const cp = svgEl(doc, "clipPath", { id: cid });
            cp.append(svgEl(doc, "rect", { x: n.x, y: n.y, width: n.w, height: n.h, rx: 8 }));
            defs.append(cp);
            const sheenG = svgEl(doc, "g", {
              "clip-path": `url(#${cid})`,
              "pointer-events": "none",
            });
            const gradId =
              sheenKind === "failed"
                ? "bat-wash-fail"
                : sheenKind === "ask"
                  ? "bat-wash-ask"
                  : sheenKind === "working"
                    ? "bat-wash-working"
                    : "bat-wash-done";
            sheenG.append(
              svgEl(doc, "rect", {
                x: n.x - n.w,
                y: n.y,
                width: n.w * 3,
                height: n.h,
                fill: `url(#${gradId})`,
                class: `t-state-sheen is-${sheenKind}`,
              }),
            );
            ng.append(sheenG);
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
      const clipVisual = (/** @type {string} */ s, /** @type {number} */ maxUnits) => {
        let units = 0;
        let out = "";
        for (const ch of s) {
          const w = ch.charCodeAt(0) > 0x2e7f ? 1.75 : 1;
          if (units + w > maxUnits) return `${out.trimEnd()}…`;
          out += ch;
          units += w;
        }
        return out;
      };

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
          state: st,
          seat: n.name,
        });
        if (ctx.onCustomizeAvatar !== undefined) {
          avSlot.addEventListener("pointerdown", (e) => {
            e.stopPropagation();
          });
          avSlot.addEventListener("click", (e) => {
            e.stopPropagation();
            ctx.onCustomizeAvatar?.(n.name, avSlot);
          });
        }
        const dotX = avX + avSize - 2;
        const dotY = avY + avSize - 2;
        if (st === "working" || st === "blocked" || st === "failed") {
          ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 3.6, class: `t-beacon ${st}` }));
        }
        ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 2.9, class: `t-dot-${st}` }));

        const hasPairRow =
          seatInfo !== null &&
          ((seatInfo.kind === "title" && seatInfo.title !== null) ||
            (seatInfo.kind === "session" && seatInfo.sessionName !== null));
        const nameY = n.y + (n.isHub ? (hasPairRow ? 22 : 25) : hasPairRow ? 19.5 : 22);
        const nm = svgEl(doc, "text", {
          x: textLeft,
          y: nameY,
          class: "t-node-name",
        });
        if (seatInfo?.kind === "title" && seatInfo.title !== null) {
          nm.textContent = visible(quoted(clipVisual(seatInfo.title, n.isHub ? 18 : 13)));
          ng.append(nm);
          const idTxt = svgEl(doc, "text", {
            x: textLeft,
            y: nameY + 11.5,
            class: "t-node-sub t-node-handle",
          });
          idTxt.textContent = visible(`@${clip(n.name, n.isHub ? 15 : 11)}`);
          ng.append(idTxt);
        } else if (seatInfo?.kind === "session" && seatInfo.sessionName !== null) {
          nm.textContent = visible(`@${clip(n.name, n.isHub ? 13 : 10)}`);
          ng.append(nm);
          const sessTxt = svgEl(doc, "text", {
            x: textLeft,
            y: nameY + 11.5,
            class: "t-node-sub t-node-handle",
          });
          sessTxt.textContent = visible(
            `session ${quoted(clipVisual(seatInfo.sessionName, n.isHub ? 12 : 7))}`,
          );
          ng.append(sessTxt);
        } else {
          nm.textContent = visible(clip(n.name, n.isHub ? 13 : 10));
          ng.append(nm);
        }
      } else {
        const dotX = n.x + (n.isHub ? 18 : 15);
        const dotY = n.y + (n.isHub ? 22 : 19);
        if (st === "working" || st === "blocked" || st === "failed") {
          ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 4, class: `t-beacon ${st}` }));
        }
        ng.append(svgEl(doc, "circle", { cx: dotX, cy: dotY, r: 3.5, class: `t-dot-${st}` }));
        const nm = svgEl(doc, "text", { x: dotX + 10, y: dotY + 4, class: "t-node-name" });
        nm.textContent = visible(clip(n.name, n.isHub ? 16 : 14));
        ng.append(nm);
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

      // D2 45° lineless flat rescue flame badge on top-right shoulder of ephemeral collaborative seats
      if (isEphemeral) {
        const fg = svgEl(doc, "g", {
          class: "t-rescue-flame",
          "data-ephemeral-seat": n.name,
        });
        const fx = n.x + n.w - 22;
        const fy = n.y - 16;
        appendSvgRescueFlame(doc, fg, fx, fy, 26, "t-rescue-glyph");
        fg.addEventListener("mousemove", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(
            e,
            "Ephemeral seat",
            ephMeta?.taskTitle ? `${ephMeta.taskTitle} · click to open` : "Temporary seat context",
          );
        });
        fg.addEventListener("mouseleave", hideTip);
        fg.addEventListener("pointerdown", (e) => e.stopPropagation());
        fg.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onSelectSeat(n.name);
        });
        ng.append(fg);
      }

      // External Dream Cloud floating above the seat's top-right shoulder (100% decoupled from avatar!)
      // Pure lineless flat puffy silhouette (zero stroke/border) matching Batolin's flat shape critters.
      const seatBg = !n.isBlackbox ? seatBackground(n.obj) : null;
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
        cg.addEventListener("mousemove", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(e, tipTitle, `${tipLines} · click to inspect background tasks`);
        });
        cg.addEventListener("mouseleave", hideTip);
        cg.addEventListener("pointerdown", (e) => e.stopPropagation());
        cg.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onSelectSeat(n.name);
        });
        ng.append(cg);
      }

      // 0034 primary.list visual anchor star on owned primary seats
      if (!n.isBlackbox && ctx.primarySeats?.has(n.name)) {
        appendSvgIcon(
          doc,
          ng,
          "star-solid",
          n.x + n.w - 36,
          n.y + (n.isHub ? 15 : 13.5),
          9,
          "t-primary-star",
        );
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

      const health = n.isBlackbox ? null : contextHealth(n.obj);
      const barX = textLeft;
      const barY = n.y + n.h - 11;
      const rightReserve = rb !== null && st !== "blocked" && st !== "failed" ? 64 : 48;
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
          y: barY - 4,
          class: `t-node-sub t-node-ctx is-${health.tier}`,
        });
        const tool = signals?.activity?.last_tool;
        const pctLabel = `${health.pct}%`;
        const maxToolChars = Math.max(4, Math.floor((barW - pctLabel.length * 6 - 10) / 6));
        sub.textContent = visible(tool ? `${clip(tool, maxToolChars)} ${pctLabel}` : pctLabel);
        ng.append(sub);
      } else {
        const sub = svgEl(doc, "text", {
          x: barX,
          y: barY,
          class: rb !== null ? "t-node-sub is-reply-blocked" : "t-node-sub",
        });
        sub.textContent = visible(
          n.isBlackbox
            ? `${SEAT_STATE_TEXT[st] ?? st} · §6.2 private`
            : rb !== null
              ? rb.badge
              : st === "unknown"
                ? String(n.obj["remote_reason"] ?? "offline")
                : (SEAT_STATE_TEXT[st] ?? st),
        );
        ng.append(sub);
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
        port.addEventListener("mousemove", (e) => {
          e.stopPropagation();
          if (viewportEl.classList.contains("is-dragging-node")) return;
          showTip(e, `@${n.name} quick link`, "Click or drag to another seat");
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
          ctx.onInteractionChange(true);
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
            ctx.onInteractionChange(false);
            if (toSeat !== null && toSeat !== n.name) {
              const fxSvg = /** @type {SVGElement | null} */ (
                /** @type {unknown} */ (doc.getElementById("canvas-fx-layer"))
              );
              emitTargetRipple(fxSvg, lay, toSeat, "blue");
              ctx.onPortConnect(n.name, toSeat);
            } else if (maxDist <= 6) {
              ctx.onPortClick?.(n.name, port);
            }
          };

          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
          window.addEventListener("pointercancel", onUp);
        });
        ng.append(port);
      }

      if (n.elevated) {
        ng.addEventListener("click", (ev) => {
          if (ev.target instanceof Element && ev.target.closest(".t-port") !== null) return;
          ev.stopPropagation();
          hideTip();
          if (isPerm) ctx.onSelectPermActor(n.name);
          else ctx.onSelectSeat(n.name);
        });
      } else {
        bindDraggable(ng, {
          offsetKey: n.name,
          multiSelectable: true,
          leadBox: n,
          ...(!n.isHub && !n.isForeign ? { seatName: n.name } : {}),
          onClick: (upEv) => {
            hideTip();
            if (isPerm) {
              ctx.onSelectPermActor(n.name);
              return;
            }
            if (upEv.shiftKey) ctx.onToggleNodeSelect(n.name);
            else ctx.onSelectSeat(n.name);
          },
        });
      }

      ng.addEventListener("mouseenter", () => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        setHoverSeatFocus(n.name);
      });
      ng.addEventListener("mousemove", (e) => {
        if (viewportEl.classList.contains("is-dragging-node")) return;
        if (isPerm && permMatrix !== null) {
          if (ctx.permActor === n.name) {
            showTip(
              e,
              `Permission actor · @${n.name}`,
              `Allow ${permMatrix.allowCount} · deny ${permMatrix.denyCount} · isolated ${permMatrix.isolatedCount}`,
            );
          } else {
            const rel = permMatrix.outgoing.get(n.name);
            showTip(
              e,
              `@${n.name} · ${rel?.effect === "allow" ? `allow (${rel.maxDeliver})` : rel?.effect === "deny" ? "denied" : "isolated"}`,
              `${rel?.ruleSource ?? "No direct route"} · click to inspect @${n.name}`,
            );
          }
          return;
        }
        const waitTxt = typeof n.obj["waiting_for"] === "string" ? n.obj["waiting_for"] : "";
        const hostTxt = n.isBlackbox
          ? "hidden"
          : typeof n.obj["host"] === "string" && n.obj["host"] !== ""
            ? n.obj["host"]
            : "unknown host";
        const devTxt = n.isBlackbox ? "device hidden (§6.2)" : (n.device ?? ctx.localDevice);
        const headLabel = !n.isBlackbox
          ? formatSeatHeading(n.obj, n.name, ctx.localDevice)
          : `@${n.name}`;
        const aboutSnippet =
          !n.isBlackbox && seatInfo?.about ? `${clip(seatInfo.about, 110)} · ` : "";
        const stepTxt = steps?.current ? ` · step: ${steps.current}` : "";
        if (rb !== null) {
          showTip(
            e,
            `${headLabel} · ${rb.badge}`,
            waitTxt ? `${waitTxt} — ${rb.fullText}` : rb.fullText,
          );
          return;
        }
        showTip(
          e,
          `${headLabel} · ${SEAT_STATE_TEXT[st] ?? st}`,
          waitTxt || `${aboutSnippet}${hostTxt} · ${devTxt}${stepTxt}`,
        );
      });
      ng.addEventListener("mouseleave", () => {
        setHoverSeatFocus(null);
        hideTip();
      });
      svg.append(ng);
    }

    // Dashed multi-selection bounding box around selected board items.
    if (!isPerm && ctx.selectedNodes.size > 0) {
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const n of lay.nodes) {
        if (n.elevated || !ctx.selectedNodes.has(n.name)) continue;
        minX = Math.min(minX, n.x);
        minY = Math.min(minY, n.y);
        maxX = Math.max(maxX, n.x + n.w);
        maxY = Math.max(maxY, n.y + n.h);
      }
      for (const gh of lay.attentionGhosts) {
        if (!ctx.selectedNodes.has(gh.seat)) continue;
        minX = Math.min(minX, gh.x);
        minY = Math.min(minY, gh.y);
        maxX = Math.max(maxX, gh.x + gh.w);
        maxY = Math.max(maxY, gh.y + gh.h);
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
      if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
        const pad = 10;
        const bx = minX - pad;
        const by = minY - pad;
        const bw = maxX - minX + pad * 2;
        const bh = maxY - minY + pad * 2;
        const selG = svgEl(doc, "g", { class: "t-sel-group-layer" });
        selG.append(
          svgEl(doc, "rect", {
            x: bx,
            y: by,
            width: bw,
            height: bh,
            rx: 14,
            class: "t-sel-group-box",
          }),
        );
        /** @type {[number, number][]} */
        const handles = [
          [bx - 3, by - 3],
          [bx + bw - 3, by - 3],
          [bx - 3, by + bh - 3],
          [bx + bw - 3, by + bh - 3],
        ];
        for (const [hx, hy] of handles) {
          selG.append(
            svgEl(doc, "rect", { x: hx, y: hy, width: 6, height: 6, rx: 2, class: "t-sel-handle" }),
          );
        }
        svg.append(selG);
      }
    }

    if (snapGuides.length > 0) {
      const sg = svgEl(doc, "g", { class: "t-layer-guides" });
      for (const gl of snapGuides) {
        sg.append(
          svgEl(doc, "line", {
            x1: gl.x1,
            y1: gl.y1,
            x2: gl.x2,
            y2: gl.y2,
            class: "t-snap-guide",
          }),
        );
      }
      svg.append(sg);
    }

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
    renderCanvasMiniMap(doc, minimapEl, lay, viewportEl, ctx.getCamera(), ctx.onPanToSvg);
    return lay;
  };

  const lay = mountLiveSvg([]);
  syncAttentionSwimlane(lay);

  // Top header line badges (icon-first!)
  lineBadgesEl.replaceChildren();
  const modeChip = doc.createElement("span");
  modeChip.className = `lb-chip ${lay.mode === "star" ? "is-star" : "is-mesh"}`;
  modeChip.title = lay.mode === "star" ? "Star topology (star.hub)" : "Mesh topology";
  modeChip.append(iconEl(doc, lay.mode === "star" ? "hub" : "mesh", { size: 11 }));
  lineBadgesEl.append(modeChip);

  const ownDevCount = new Set(
    seats
      .filter((s) => s["user"] === undefined || s["user"] === ctx.me)
      .map((s) => (typeof s["device_name"] === "string" ? s["device_name"] : ctx.localDevice)),
  ).size;
  if (ownDevCount > 1) {
    const dc = doc.createElement("span");
    dc.className = "lb-chip";
    dc.title = `${ownDevCount} devices`;
    dc.append(iconEl(doc, "server", { size: 11 }), te(doc, "span", String(ownDevCount)));
    lineBadgesEl.append(dc);
  }
  if (lay.team) {
    const uCount = new Set(seats.map((s) => String(s["user"] ?? ctx.me))).size;
    const uc = doc.createElement("span");
    uc.className = "lb-chip";
    uc.title = `${uCount} collaborators (isolated + open gates)`;
    uc.append(iconEl(doc, "gate", { size: 11 }), te(doc, "span", String(uCount)));
    lineBadgesEl.append(uc);
  }

  // Canvas floating top-right numeric status pills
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
  if (ctx.expandedPools.size > 0 && typeof ctx.onCollapseAllPools === "function") {
    const foldBtn = doc.createElement("button");
    foldBtn.type = "button";
    foldBtn.className = "pool-collapse-pill";
    foldBtn.title = "Collapse expanded pools";
    foldBtn.textContent = `Collapse pools (${ctx.expandedPools.size}) ×`;
    foldBtn.addEventListener("click", () => ctx.onCollapseAllPools?.());
    metaEl.append(foldBtn);
  }

  // Docked Shared Account Quota Rail
  if (acctPools.length === 0) {
    accountRailEl.hidden = true;
    accountRailEl.replaceChildren();
  } else {
    accountRailEl.hidden = false;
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
      chip.append(iconEl(doc, hostIconName(pool.host), { size: 12 }), te(doc, "span", shortLbl));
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
      chip.addEventListener("mouseenter", () => ctx.onHoverAccount(pool.id));
      chip.addEventListener("mouseleave", () => ctx.onHoverAccount(null));
      chip.addEventListener("click", () => ctx.onClickAccount(pool.id));
      accountRailEl.append(chip);
    }
  }
  const doneSig = graphHost.dataset["pendingSig"];
  if (doneSig !== undefined && doneSig !== "") {
    TERRITORY_RENDER_CACHE.set(graphHost, { sig: doneSig, lay, setHover: activeSetHover });
  }
  return lay;
}
