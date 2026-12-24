// All-lines overview canvas (#cosmos-stage).

import { octagonPoints, svgEl, te } from "./canvas-shared.js";
import { clip, constellationLayout, stateClass } from "./graph.js";
import { appendSvgIcon, deviceIconName, hostIconName } from "./icons.js";
import { visible } from "./text.js";

/**
 * Unified Spatial Multi-Line Orbital Cosmos (`#cosmos-stage`):
 * Replaces flat mini-flowchart Grid cards with Living Orbital Radar Islands floating in one
 * shared cosmos, tethered down to your Shared Physical Machines & Owned Account Quota Pools!
 *
 * @param {{
 *   doc: Document,
 *   stageEl: HTMLElement,
 *   viewportEl: HTMLElement,
 *   tooltipEl: HTMLElement,
 *   currentLine: string | null,
 *   islands: {
 *     line: string, displayName?: string, color?: string,
 *     mode: "star" | "mesh", team: boolean, hubName: string | null,
 *     seats: Record<string, unknown>[], blockedCount: number, workingCount: number, waitCount: number,
 *     doneTasks: number, totalTasks: number,
 *   }[],
 *   resources: { devices: import("./threads.js").SharedResourceNode[], quotas: import("./threads.js").SharedResourceNode[] },
 *   offsets: Map<string, { dx: number, dy: number }>,
 *   focusKey: string | null,
 *   animateEnter?: boolean,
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
  if (ctx.islands.length === 0) {
    stageEl.replaceChildren(
      te(doc, "p", "Loading lines and shared resources…", { className: "hint" }),
    );
    return;
  }

  /** @param {string} st */
  const dotColor = (st) =>
    st === "working"
      ? "#0ea5e9"
      : st === "blocked"
        ? "#f5b82e"
        : st === "failed"
          ? "#ef4444"
          : st === "idle"
            ? "#10b981"
            : "#94a3b8";

  /** @type {Record<string, { main: string, ringB: string, tint: string, aura: string, pod: string }>} */
  const ISLAND_HUES = {
    sky: {
      main: "#0ea5e9",
      ringB: "#f5b82e",
      tint: "#eef8ff",
      aura: "rgba(56, 189, 248, 0.24)",
      pod: "rgba(14, 165, 233, 0.12)",
    },
    gold: {
      main: "#eab308",
      ringB: "#38bdf8",
      tint: "#fffbeb",
      aura: "rgba(245, 184, 46, 0.26)",
      pod: "rgba(245, 184, 46, 0.14)",
    },
    emerald: {
      main: "#10b981",
      ringB: "#38bdf8",
      tint: "#ecfdf5",
      aura: "rgba(16, 185, 129, 0.22)",
      pod: "rgba(16, 185, 129, 0.12)",
    },
    violet: {
      main: "#8b5cf6",
      ringB: "#38bdf8",
      tint: "#f5f3ff",
      aura: "rgba(139, 92, 246, 0.20)",
      pod: "rgba(139, 92, 246, 0.12)",
    },
    coral: {
      main: "#f97316",
      ringB: "#f5b82e",
      tint: "#fff7ed",
      aura: "rgba(249, 115, 22, 0.22)",
      pod: "rgba(249, 115, 22, 0.12)",
    },
    slate: {
      main: "#64748b",
      ringB: "#38bdf8",
      tint: "#f8fafc",
      aura: "rgba(148, 163, 184, 0.20)",
      pod: "rgba(100, 116, 139, 0.11)",
    },
  };
  const hueOf = (/** @type {string | undefined} */ c) =>
    ISLAND_HUES[c ?? "sky"] ?? ISLAND_HUES["sky"];

  /** @param {{ clientX: number, clientY: number }} pt @param {string} title @param {string} sub */
  const showTipAt = (pt, title, sub) => {
    const r = viewportEl.getBoundingClientRect();
    tooltipEl.replaceChildren(
      te(doc, "div", title, { className: "tt-head" }),
      te(doc, "div", sub, { className: "tt-sub" }),
    );
    tooltipEl.hidden = false;
    const tw = tooltipEl.offsetWidth || 230;
    const th = tooltipEl.offsetHeight || 50;
    const x = Math.min(Math.max(10, pt.clientX - r.left + 14), Math.max(10, r.width - tw - 12));
    const preferAbove = pt.clientY - r.top > r.height * 0.56;
    const rawY = preferAbove ? pt.clientY - r.top - th - 14 : pt.clientY - r.top + 14;
    const y = Math.min(Math.max(10, rawY), Math.max(10, r.height - th - 10));
    tooltipEl.style.left = `${Math.round(x)}px`;
    tooltipEl.style.top = `${Math.round(y)}px`;
  };
  const hideTip = () => {
    tooltipEl.hidden = true;
  };

  let localFocus = ctx.focusKey;

  const mountCosmos = () => {
    const vpW = Math.max(960, Math.round(viewportEl.clientWidth - 28));
    const lay = constellationLayout({
      width: vpW,
      islands: ctx.islands,
      devices: ctx.resources.devices,
      quotas: ctx.resources.quotas,
      offsets: ctx.offsets,
      showAddGhost: typeof ctx.onCreateProject === "function",
    });

    const svg = svgEl(doc, "svg", {
      viewBox: `0 0 ${lay.width} ${lay.height}`,
      role: "img",
      "aria-label": "batolin all-lines overview",
    });

    // Luminous Porcelain-Glass Star-Island Material Definitions (pure SVG gradients, 100% CSP safe)
    const cDefs = svgEl(doc, "defs", {});
    for (const [hueKey, h] of Object.entries(ISLAND_HUES)) {
      const glassGrad = svgEl(doc, "radialGradient", {
        id: `c-glass-${hueKey}`,
        cx: "34%",
        cy: "28%",
        r: "72%",
      });
      glassGrad.append(
        svgEl(doc, "stop", { offset: "0%", "stop-color": "#ffffff", "stop-opacity": "0.98" }),
        svgEl(doc, "stop", { offset: "64%", "stop-color": "#ffffff", "stop-opacity": "0.90" }),
        svgEl(doc, "stop", { offset: "100%", "stop-color": h.tint, "stop-opacity": "0.95" }),
      );
      cDefs.append(glassGrad);

      const haloGrad = svgEl(doc, "radialGradient", {
        id: `c-halo-${hueKey}`,
        cx: "50%",
        cy: "50%",
        r: "50%",
      });
      haloGrad.append(
        svgEl(doc, "stop", { offset: "38%", "stop-color": h.main, "stop-opacity": "0.18" }),
        svgEl(doc, "stop", { offset: "78%", "stop-color": h.main, "stop-opacity": "0.06" }),
        svgEl(doc, "stop", { offset: "100%", "stop-color": h.main, "stop-opacity": "0" }),
      );
      cDefs.append(haloGrad);

      const ringGrad = svgEl(doc, "linearGradient", {
        id: `c-ring-${hueKey}`,
        x1: "0%",
        y1: "0%",
        x2: "100%",
        y2: "100%",
      });
      ringGrad.append(
        svgEl(doc, "stop", { offset: "0%", "stop-color": h.main, "stop-opacity": "0.62" }),
        svgEl(doc, "stop", { offset: "55%", "stop-color": h.ringB, "stop-opacity": "0.48" }),
        svgEl(doc, "stop", { offset: "100%", "stop-color": h.main, "stop-opacity": "0.18" }),
      );
      cDefs.append(ringGrad);
    }
    const badHalo = svgEl(doc, "radialGradient", {
      id: "c-halo-bad",
      cx: "50%",
      cy: "50%",
      r: "50%",
    });
    badHalo.append(
      svgEl(doc, "stop", { offset: "38%", "stop-color": "#ef4444", "stop-opacity": "0.22" }),
      svgEl(doc, "stop", { offset: "100%", "stop-color": "#ef4444", "stop-opacity": "0" }),
    );
    cDefs.append(badHalo);
    svg.append(cDefs);

    /** @type {{ el: SVGElement, line: string, resourceId: string }[]} */
    const tetherEls = [];
    /** @type {{ el: SVGElement, id: string }[]} */
    const resEls = [];
    /** @type {{ el: SVGElement, line: string }[]} */
    const islandEls = [];

    /** Updates cross-line contention spotlight classes instantly in-place (zero DOM rebuild!). */
    const applySpotlight = (/** @type {string | null} */ fk) => {
      localFocus = fk;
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
          for (const t of lay.tethers) if (t.line === ln) hiResources.add(t.resourceId);
        } else {
          hiResources.add(fk);
          for (const t of lay.tethers) if (t.resourceId === fk) hiLines.add(t.line);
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
      for (const item of islandEls) {
        const isHi = hiLines?.has(item.line) ?? false;
        item.el.classList.toggle("is-hi", isHi);
        item.el.classList.toggle("is-dim", hiLines !== null && !isHi);
      }
    };

    // 1. Resource Tether Arcs (Line Islands -> Shared Physical Machines & Owned Account Quotas)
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
      tetherEls.push({ el: pathEl, line: t.line, resourceId: t.resourceId });
    }
    svg.append(tetherLayer);

    // 2. Spine Section Labels positioned cleanly BELOW resource cards (concise to never collide!)
    if (lay.devices.length > 0) {
      const d0 = /** @type {import("./graph.js").CosmosResource} */ (lay.devices[0]);
      const dLast = /** @type {import("./graph.js").CosmosResource} */ (
        lay.devices[lay.devices.length - 1]
      );
      const midX = (d0.x + dLast.x + dLast.w) / 2;
      const dl = svgEl(doc, "text", {
        x: midX,
        y: d0.y + d0.h + 18,
        "text-anchor": "middle",
        class: "c-spine-lbl",
      });
      dl.textContent = "Shared devices";
      svg.append(dl);
    }
    if (lay.quotas.length > 0) {
      const q0 = /** @type {import("./graph.js").CosmosResource} */ (lay.quotas[0]);
      const qLast = /** @type {import("./graph.js").CosmosResource} */ (
        lay.quotas[lay.quotas.length - 1]
      );
      const midX = (q0.x + qLast.x + qLast.w) / 2;
      const ql = svgEl(doc, "text", {
        x: midX,
        y: q0.y + q0.h + 18,
        "text-anchor": "middle",
        class: "c-spine-lbl",
      });
      ql.textContent = "Shared account quotas";
      svg.append(ql);
    }

    // 3. Shared Physical Machine & Account Quota Nodes along the lower spine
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
      nm.textContent = visible(clip(res.label, 16));
      rg.append(nm);

      const sub = svgEl(doc, "text", { x: res.x + 27, y: res.y + 35, class: "c-res-sub" });
      sub.textContent =
        res.kind === "device"
          ? `${res.lines.length} lines · ${res.sub}`
          : `${res.sub} · ${res.lines.length} lines`;
      rg.append(sub);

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

      const lineDesc = res.lines.map((l) => `${l.line} (${l.seats})`).join(" · ");
      const tipTitle =
        res.kind === "quota" && res.level === "at"
          ? `${res.label} · ${res.sub} quota full`
          : `${res.label} (${res.sub})`;
      rg.addEventListener("mouseenter", (e) => {
        applySpotlight(res.id);
        ctx.onFocusChange(res.id);
        showTipAt(e, tipTitle, `Lines: ${lineDesc}`);
      });
      rg.addEventListener("mousemove", (e) => {
        showTipAt(e, tipTitle, `Lines: ${lineDesc}`);
      });
      rg.addEventListener("mouseleave", () => {
        hideTip();
        applySpotlight(null);
        ctx.onFocusChange(null);
      });
      resEls.push({ el: rg, id: res.id });
      svg.append(rg);
    }

    // 4. Living Luminous Star Islands (Tilted Planetary Ring + Porcelain Glass Sphere + Orbit Satellites)
    lay.islands.forEach((isl, islIdx) => {
      const isCur = isl.line === ctx.currentLine;
      const hasFail = isl.seats.some((s) => stateClass(s["state"]) === "failed");
      const hueKey = isl.color && ISLAND_HUES[isl.color] !== undefined ? isl.color : "sky";
      const hue = hueOf(hueKey);
      const ig = svgEl(doc, "g", {
        class: [
          "c-island",
          isCur ? "is-current" : "",
          isl.blockedCount > 0 ? "has-needs" : "",
          isl.workingCount > 0 ? "is-alive" : "",
          ctx.animateEnter ? "is-entering" : "",
        ]
          .filter(Boolean)
          .join(" "),
        "data-const-line": isl.line,
      });
      if (ctx.animateEnter) {
        ig.style.setProperty("--stagger", `${islIdx * 36}ms`);
      }

      const auraGradId = hasFail
        ? "c-halo-bad"
        : isl.blockedCount > 0
          ? "c-halo-gold"
          : `c-halo-${hueKey}`;
      ig.append(
        svgEl(doc, "circle", {
          cx: isl.cx,
          cy: isl.cy,
          r: isl.r + 22,
          fill: `url(#${auraGradId})`,
          class: "c-isl-bloom",
        }),
      );

      // Back half of tilted elliptical planetary ring (sweeps BEHIND the glass island)
      const ringRx = isl.r + 18;
      const ringRy = Math.round(isl.r * 0.34);
      const ringRot = `rotate(-16 ${isl.cx} ${isl.cy})`;
      ig.append(
        svgEl(doc, "path", {
          d: `M ${isl.cx - ringRx} ${isl.cy} A ${ringRx} ${ringRy} 0 0 1 ${isl.cx + ringRx} ${isl.cy}`,
          transform: ringRot,
          fill: "none",
          stroke: `url(#c-ring-${hueKey})`,
          "stroke-width": 1.6,
          "stroke-dasharray": isl.seats.length === 0 ? "3 4" : "",
          class: "c-isl-ring-back",
        }),
      );

      // Levitated translucent porcelain-glass island sphere + crisp top-left glass specular crescent
      ig.append(
        svgEl(doc, "circle", {
          cx: isl.cx,
          cy: isl.cy,
          r: isl.r,
          fill: `url(#c-glass-${hueKey})`,
          class: "c-isl-aura",
        }),
      );
      ig.append(
        svgEl(doc, "path", {
          d: `M ${isl.cx - isl.r * 0.64} ${isl.cy - isl.r * 0.32} A ${isl.r * 0.72} ${isl.r * 0.72} 0 0 1 ${isl.cx + isl.r * 0.14} ${isl.cy - isl.r * 0.72}`,
          fill: "none",
          stroke: "rgba(255,255,255,0.92)",
          "stroke-width": 2.4,
          "stroke-linecap": "round",
          class: "c-isl-specular",
        }),
      );

      ig.append(
        svgEl(doc, "circle", {
          cx: isl.cx,
          cy: isl.cy,
          r: Math.round(isl.r * 0.64),
          class: "c-isl-inner-orbit",
        }),
      );
      ig.append(
        svgEl(doc, "circle", {
          cx: isl.cx,
          cy: isl.cy,
          r: Math.round(isl.r * 0.36),
          class: "c-isl-inner-orbit is-soft",
        }),
      );

      const progR = isl.r - 5;
      const circ = 2 * Math.PI * progR;
      const ratio =
        isl.totalTasks > 0
          ? Math.max(0.14, Math.min(1, isl.doneTasks / isl.totalTasks))
          : isl.workingCount > 0
            ? 0.42
            : 0.16;
      ig.append(svgEl(doc, "circle", { cx: isl.cx, cy: isl.cy, r: progR, class: "c-isl-track" }));
      ig.append(
        svgEl(doc, "circle", {
          cx: isl.cx,
          cy: isl.cy,
          r: progR,
          class: "c-isl-prog",
          stroke: isl.blockedCount > 0 ? "#f5b82e" : hue.main,
          "stroke-dasharray": `${(circ * ratio).toFixed(1)} ${circ.toFixed(1)}`,
          transform: `rotate(-90 ${isl.cx} ${isl.cy})`,
        }),
      );

      const nonHub = isl.seats.filter((s) => String(s["seat"]) !== isl.hubName);

      if (isl.team) {
        ig.append(
          svgEl(doc, "path", {
            d: `M ${isl.cx + 12} ${isl.cy - 40} Q ${isl.cx + 26} ${isl.cy} ${isl.cx + 12} ${isl.cy + 40}`,
            fill: "none",
            stroke: "rgba(227,164,41,0.7)",
            "stroke-width": 1.3,
            "stroke-dasharray": "3 3",
          }),
        );
      }

      if (nonHub.length > 0) {
        const activeList = nonHub
          .filter((s) => {
            const st = stateClass(s["state"]);
            return st === "working" || st === "blocked" || st === "failed";
          })
          .slice(0, 6);
        const idleList = nonHub.filter((s) => !activeList.includes(s)).slice(0, 10);
        const drawOrbitDots = (
          /** @type {Record<string, unknown>[]} */ list,
          /** @type {number} */ orbR,
          /** @type {number} */ startAng,
        ) => {
          list.forEach((s, i) => {
            const a = startAng + (i / Math.max(1, list.length)) * Math.PI * 2;
            const ox = isl.cx + Math.cos(a) * orbR;
            const oy = isl.cy + Math.sin(a) * orbR;
            const st = stateClass(s["state"]);
            const ctrlA = a + 0.25;
            const mx = isl.cx + Math.cos(ctrlA) * (orbR * 0.55);
            const my = isl.cy + Math.sin(ctrlA) * (orbR * 0.55);
            ig.append(
              svgEl(doc, "path", {
                d: `M ${isl.cx} ${isl.cy} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ox.toFixed(1)} ${oy.toFixed(1)}`,
                fill: "none",
                stroke:
                  st === "working"
                    ? "rgba(14,165,233,0.34)"
                    : st === "blocked"
                      ? "rgba(245,184,46,0.44)"
                      : "rgba(96,126,162,0.14)",
                "stroke-width": st === "working" || st === "blocked" ? 1.15 : 0.9,
              }),
            );
            if (st === "blocked" || st === "failed") {
              ig.append(
                svgEl(doc, "circle", {
                  cx: ox,
                  cy: oy,
                  r: 7.2,
                  fill: "none",
                  stroke: dotColor(st),
                  "stroke-width": 1.3,
                }),
              );
            } else if (st === "working") {
              ig.append(
                svgEl(doc, "circle", {
                  cx: ox,
                  cy: oy,
                  r: 7,
                  fill: "rgba(14,165,233,0.16)",
                  class: "c-sat-pulse",
                }),
              );
            }
            ig.append(
              svgEl(doc, "circle", {
                cx: ox,
                cy: oy,
                r: st === "idle" ? 3.8 : 4.4,
                fill: dotColor(st),
              }),
            );
          });
        };
        if (activeList.length > 0 && idleList.length > 0) {
          drawOrbitDots(activeList, 25, -Math.PI / 2);
          drawOrbitDots(idleList, 44, -Math.PI / 2 + 0.3);
        } else {
          drawOrbitDots(activeList.length > 0 ? activeList : idleList, 36, -Math.PI / 2);
        }
      }

      if (isl.mode === "star") {
        ig.append(
          svgEl(doc, "polygon", {
            points: octagonPoints(isl.cx - 10, isl.cy - 10, 20, 20, 5.5),
            fill: "#ffffff",
            stroke: hue.main,
            "stroke-width": 1.5,
          }),
        );
        ig.append(svgEl(doc, "circle", { cx: isl.cx, cy: isl.cy, r: 3.5, fill: "#f5b82e" }));
      } else {
        ig.append(
          svgEl(doc, "polygon", {
            points: `${isl.cx},${isl.cy - 8} ${isl.cx + 2.4},${isl.cy - 2.4} ${isl.cx + 8},${isl.cy} ${isl.cx + 2.4},${isl.cy + 2.4} ${isl.cx},${isl.cy + 8} ${isl.cx - 2.4},${isl.cy + 2.4} ${isl.cx - 8},${isl.cy} ${isl.cx - 2.4},${isl.cy - 2.4}`,
            fill: hue.main,
            opacity: isl.seats.length === 0 ? 0.5 : 0.85,
          }),
        );
      }

      // Front half of tilted planetary ring sweeping IN FRONT of lower glass hemisphere!
      ig.append(
        svgEl(doc, "path", {
          d: `M ${isl.cx + ringRx} ${isl.cy} A ${ringRx} ${ringRy} 0 0 1 ${isl.cx - ringRx} ${isl.cy}`,
          transform: ringRot,
          fill: "none",
          stroke: `url(#c-ring-${hueKey})`,
          "stroke-width": 2.1,
          "stroke-linecap": "round",
          "stroke-dasharray": isl.seats.length === 0 ? "3 4" : "",
          class: "c-isl-ring-front",
        }),
      );

      if (isl.blockedCount > 0) {
        const bg = svgEl(doc, "g", { class: `c-isl-badge${hasFail ? " is-bad" : ""}` });
        const bx = isl.cx + isl.r - 20;
        const by = isl.cy - isl.r + 4;
        bg.append(svgEl(doc, "rect", { x: bx - 18, y: by - 9, width: 44, height: 18, rx: 6 }));
        const bt = svgEl(doc, "text", { x: bx + 4, y: by + 3.5, "text-anchor": "middle" });
        bt.textContent = `${isl.blockedCount} waiting`;
        bg.append(bt);
        ig.append(bg);
      }

      const displayLabel = isl.displayName && isl.displayName !== "" ? isl.displayName : isl.line;
      const nameTxt = svgEl(doc, "text", {
        x: isl.cx,
        y: isl.cy + isl.r + 21,
        "text-anchor": "middle",
        class: "c-isl-name",
      });
      nameTxt.textContent = visible(clip(displayLabel, 18));
      ig.append(nameTxt);

      const metaBits = [`${isl.seats.length} seats`];
      if (isl.workingCount > 0) metaBits.push(`${isl.workingCount} busy`);
      if (isl.waitCount > 0) metaBits.push(`${isl.waitCount} wait`);
      const metaTxt = svgEl(doc, "text", {
        x: isl.cx,
        y: isl.cy + isl.r + 35,
        "text-anchor": "middle",
        class: "c-isl-meta",
      });
      metaTxt.textContent = metaBits.join(" · ");
      ig.append(metaTxt);

      const canEditProj = typeof ctx.onEditProject === "function";
      const qx = canEditProj ? isl.cx - 32 : isl.cx - 21;
      const qBtn = svgEl(doc, "g", { class: "c-isl-quick cc-quick-btn" });
      qBtn.append(
        svgEl(doc, "rect", {
          x: qx,
          y: isl.cy + isl.r + 42,
          width: 42,
          height: 18,
          rx: 6,
        }),
      );
      const qt = svgEl(doc, "text", {
        x: qx + 21,
        y: isl.cy + isl.r + 54,
        "text-anchor": "middle",
      });
      qt.textContent = "Jump";
      qBtn.append(qt);
      qBtn.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      qBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        hideTip();
        ctx.onQuickDispatchLine(isl.line, qBtn);
      });
      ig.append(qBtn);

      if (canEditProj) {
        const eBtn = svgEl(doc, "g", { class: "c-isl-quick c-isl-edit" });
        eBtn.append(
          svgEl(doc, "rect", {
            x: qx + 46,
            y: isl.cy + isl.r + 42,
            width: 22,
            height: 18,
            rx: 6,
          }),
        );
        appendSvgIcon(doc, eBtn, "edit", qx + 51.5, isl.cy + isl.r + 45.5, 11, "c-isl-edit-ic");
        eBtn.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          e.preventDefault();
        });
        eBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          hideTip();
          ctx.onEditProject?.(isl.line);
        });
        ig.append(eBtn);
      }

      ig.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        const target = /** @type {Element | null} */ (e.target);
        if (target !== null && target.closest(".c-isl-quick") !== null) return;
        e.stopPropagation();
        e.preventDefault();
        const startX = e.clientX;
        const startY = e.clientY;
        const r = svg.getBoundingClientRect();
        const sx = r.width > 0 ? lay.width / r.width : 1;
        const sy = r.height > 0 ? lay.height / r.height : 1;
        const key = `island:${isl.line}`;
        const base = ctx.offsets.get(key) ?? { dx: 0, dy: 0 };
        let dragged = false;
        let rafId = 0;

        /** @param {PointerEvent} mv */
        const onMove = (mv) => {
          if (!dragged && Math.hypot(mv.clientX - startX, mv.clientY - startY) < 5) return;
          dragged = true;
          hideTip();
          ctx.offsets.set(key, {
            dx: Math.round(base.dx + (mv.clientX - startX) * sx),
            dy: Math.round(base.dy + (mv.clientY - startY) * sy),
          });
          if (rafId === 0) {
            rafId = requestAnimationFrame(() => {
              rafId = 0;
              mountCosmos();
            });
          }
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          if (rafId !== 0) cancelAnimationFrame(rafId);
          if (!dragged) {
            hideTip();
            const ib = ig.getBoundingClientRect();
            ctx.onSelectLine(isl.line, {
              cx: ib.left + ib.width / 2,
              cy: ib.top + ib.height / 2,
            });
          }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      });

      const islTipTitle = `${displayLabel}${displayLabel !== isl.line ? ` (${isl.line})` : ""} · ${isl.mode}${isl.team ? " · team" : ""}`;
      const islTipSub = `${isl.seats.length} seats · ${isl.workingCount} working · ${isl.blockedCount} blocked. Click to open or drag to reposition.`;
      ig.addEventListener("mouseenter", (e) => {
        applySpotlight(`line:${isl.line}`);
        ctx.onFocusChange(`line:${isl.line}`);
        showTipAt(e, islTipTitle, islTipSub);
      });
      ig.addEventListener("mousemove", (e) => showTipAt(e, islTipTitle, islTipSub));
      ig.addEventListener("mouseleave", () => {
        hideTip();
        applySpotlight(null);
        ctx.onFocusChange(null);
      });
      islandEls.push({ el: ig, line: isl.line });
      svg.append(ig);
    });

    // 5. Floating "+ 新建项目" Translucent Ghost Star Island
    if (lay.addGhost !== null && typeof ctx.onCreateProject === "function") {
      const gh = lay.addGhost;
      const gg = svgEl(doc, "g", { class: "c-island c-ghost-island", "data-cosmos-add": "1" });
      const grx = gh.r + 15;
      const gry = Math.round(gh.r * 0.34);
      gg.append(
        svgEl(doc, "ellipse", {
          cx: gh.cx,
          cy: gh.cy,
          rx: grx,
          ry: gry,
          transform: `rotate(-16 ${gh.cx} ${gh.cy})`,
          class: "c-ghost-ring",
        }),
      );
      gg.append(svgEl(doc, "circle", { cx: gh.cx, cy: gh.cy, r: gh.r, class: "c-ghost-orb" }));
      appendSvgIcon(doc, gg, "plus", gh.cx - 10, gh.cy - 10, 20, "c-ghost-ic");
      const gl = svgEl(doc, "text", {
        x: gh.cx,
        y: gh.cy + gh.r + 22,
        "text-anchor": "middle",
        class: "c-isl-name c-ghost-lbl",
      });
      gl.textContent = "New line";
      const gs = svgEl(doc, "text", {
        x: gh.cx,
        y: gh.cy + gh.r + 36,
        "text-anchor": "middle",
        class: "c-isl-meta",
      });
      gs.textContent = "Separate line workspace";
      gg.append(gl, gs);
      gg.addEventListener("click", (ev) => {
        ev.stopPropagation();
        hideTip();
        ctx.onCreateProject?.();
      });
      gg.addEventListener("mouseenter", (e) =>
        showTipAt(e, "New line", "Create a separate line workspace"),
      );
      gg.addEventListener("mouseleave", hideTip);
      svg.append(gg);
    }

    svg.addEventListener("mouseleave", () => {
      hideTip();
      if (localFocus !== null) {
        applySpotlight(null);
        ctx.onFocusChange(null);
      }
    });

    stageEl.replaceChildren(svg);
    applySpotlight(localFocus);
  };

  mountCosmos();
}
