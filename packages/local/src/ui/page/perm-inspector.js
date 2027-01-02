// Permission lens inspector and dry-run policy probe (#perm-inspector).

import { prefersReducedMotion, te } from "./canvas-shared.js";
import { iconEl } from "./icons.js";
import { visible } from "./text.js";
import { dryRunDispatch, evaluatePermissions } from "./threads.js";
import { t as say } from "./words-board.js";

/**
 * Floating Permission Governance & Live Dry-Run Policy Inspector (`#perm-inspector`),
 * visible when Canvas Lens === `"perm"`.
 *
 * @param {{
 *   doc: Document,
 *   el: HTMLElement,
 *   visible: boolean,
 *   rules: Record<string, unknown> | null,
 *   objects: Map<string, Record<string, unknown>>,
 *   me: string,
 *   localDevice?: string | null,
 *   lineRole?: "owner" | "collaborator" | "unknown",
 *   actor: string,
 *   dryTarget: string,
 *   dryTier: "passive" | "turn" | "now",
 *   onChangeTarget: (seat: string) => void,
 *   onChangeTier: (tier: "passive" | "turn" | "now") => void,
 *   onExitPermLens: () => void,
 * }} ctx
 * @returns {{ target: string, verdict: "allow" | "warn" | "deny" | null }}
 */
export function renderPermissionInspector(ctx) {
  const { doc, el } = ctx;
  if (!ctx.visible) {
    if (!el.hidden) {
      el.classList.remove("is-open");
      const prevTimer = Number(el.dataset["hideTimer"] ?? "0");
      if (prevTimer !== 0) clearTimeout(prevTimer);
      el.dataset["hideTimer"] = String(
        setTimeout(
          () => {
            if (!el.classList.contains("is-open")) {
              el.hidden = true;
              el.replaceChildren();
            }
          },
          prefersReducedMotion() ? 0 : 190,
        ),
      );
    }
    return { target: "", verdict: null };
  }
  const prevTimer = Number(el.dataset["hideTimer"] ?? "0");
  if (prevTimer !== 0) {
    clearTimeout(prevTimer);
    delete el.dataset["hideTimer"];
  }
  const wasHidden = el.hidden;
  el.hidden = false;
  if (wasHidden) {
    el.classList.remove("is-open");
    void el.offsetWidth;
    requestAnimationFrame(() => el.classList.add("is-open"));
  } else {
    el.classList.add("is-open");
  }
  const ruleOpts = {
    localDevice: ctx.localDevice ?? null,
    ...(ctx.lineRole === "owner" || ctx.lineRole === "collaborator" ? { role: ctx.lineRole } : {}),
  };
  const mat = evaluatePermissions(ctx.rules, ctx.objects, ctx.me, ctx.actor, ruleOpts);
  const allSeats = [...ctx.objects.values()]
    .filter((o) => "instance" in o)
    .map((o) => String(o["seat"]))
    .filter((s) => s !== ctx.actor)
    .sort((a, b) => a.localeCompare(b));
  const target = allSeats.includes(ctx.dryTarget) ? ctx.dryTarget : (allSeats[0] ?? "");

  const head = doc.createElement("div");
  head.className = "pi-head";
  const actorEl = doc.createElement("span");
  actorEl.className = "pi-actor";
  actorEl.append(
    iconEl(doc, "shield", { size: 14 }),
    te(doc, "span", mat.isPerson ? say("perm.actorYou", { me: ctx.me }) : `@${ctx.actor}`),
  );
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn-subtle sm";
  closeBtn.textContent = say("perm.exitLens");
  closeBtn.addEventListener("click", ctx.onExitPermLens);
  head.append(actorEl, closeBtn);

  const stats = doc.createElement("div");
  stats.className = "pi-stats";
  stats.append(
    te(doc, "span", say("perm.pillAllow", { count: mat.allowCount }), {
      className: "pi-pill is-allow",
    }),
    ...(mat.manageCount > 0
      ? [
          te(doc, "span", say("perm.pillManage", { count: mat.manageCount }), {
            className: "pi-pill is-manage",
          }),
        ]
      : []),
    ...(mat.denyCount > 0
      ? [
          te(doc, "span", say("perm.pillDeny", { count: mat.denyCount }), {
            className: "pi-pill is-deny",
          }),
        ]
      : []),
    ...(mat.isolatedCount > 0
      ? [
          te(doc, "span", say("perm.pillIsolated", { count: mat.isolatedCount }), {
            className: "pi-pill is-iso",
          }),
        ]
      : []),
  );

  const dry = doc.createElement("div");
  dry.className = "pi-dry";
  dry.append(te(doc, "span", say("perm.dryRunHeading"), { className: "pi-sub" }));

  const row = doc.createElement("div");
  row.className = "pi-dry-row";
  const sel = doc.createElement("select");
  sel.className = "pi-dry-sel";
  sel.id = "pi-target-sel";
  sel.setAttribute("aria-label", say("perm.ariaTargetSeat"));
  for (const s of allSeats) {
    const opt = doc.createElement("option");
    opt.value = s;
    opt.textContent = visible(`→ @${s}`);
    sel.append(opt);
  }
  sel.value = target;
  sel.addEventListener("change", () => ctx.onChangeTarget(sel.value));

  const tiers = doc.createElement("div");
  tiers.className = "pi-tier-group";
  for (const tier of /** @type {const} */ (["passive", "turn", "now"])) {
    const b = doc.createElement("button");
    b.type = "button";
    b.className = `pi-tier-btn${ctx.dryTier === tier ? " is-on" : ""}`;
    b.dataset["dryTier"] = tier;
    b.textContent =
      tier === "passive"
        ? say("perm.tierPassive")
        : tier === "turn"
          ? say("perm.tierTurn")
          : say("perm.tierNow");
    b.addEventListener("click", () => ctx.onChangeTier(tier));
    tiers.append(b);
  }
  row.append(sel, tiers);
  dry.append(row);

  /** @type {"allow" | "warn" | "deny" | null} */
  let dryVerdict = null;
  if (target !== "") {
    const v = dryRunDispatch(
      ctx.rules,
      ctx.objects,
      ctx.me,
      ctx.actor,
      target,
      ctx.dryTier,
      ruleOpts,
    );
    dryVerdict = v.verdict;
    const box = doc.createElement("div");
    box.className = `pi-verdict is-${v.verdict}`;
    box.id = "pi-verdict";
    box.append(te(doc, "b", v.headline), te(doc, "span", v.detail));
    dry.append(box);
  }

  el.replaceChildren(head, stats, dry);
  return { target, verdict: dryVerdict };
}

/**
 * Renders the live interactive MiniMap radar in `#canvas-minimap`.
 * @param {Document} doc
 * @param {HTMLElement} minimapEl
 * @param {import("./graph.js").TerritoryLayout} lay
 * @param {HTMLElement} viewportEl
 * @param {{ tx: number, ty: number, scale: number }} cam
 * @param {(svgX: number, svgY: number, svgW: number, svgH: number) => void} onPanToSvg
 */
