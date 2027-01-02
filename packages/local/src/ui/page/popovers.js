// Shared top-bar popovers, custom line selector menu, avatar customizer, and tooltips.
// Pure DOM nodes only; 100% CSP safe.

import {
  AVATAR_EYEWEAR,
  AVATAR_HATS,
  AVATAR_SKINS,
  createAvatarMedallion,
  getSeatAvatar,
  resetSeatAvatarOverride,
  setSeatAvatarOverride,
} from "./avatars.js";
import { iconEl } from "./icons.js";
import {
  activeSnoozeEntries,
  formatHistoryTime,
  getDesktopNotificationPermission,
  requestDesktopNotificationPermission,
  snoozeKey,
} from "./notify.js";
import { textElement, visible } from "./text.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

const TRIAGE_KEEP_OPEN_SELECTOR =
  "#triage-dock, #for-you-pill, #needs-pill, #link-confirm-sheet, #link-confirm-backdrop, #proposal-sheet, #proposal-backdrop";

/**
 * Top-bar popovers and menus whose open surface sits directly below `header.top`.
 * Used to prevent adjacent header buttons from painting `#ui-tooltip` over an open popover (#1094).
 */
export const TOP_POPOVER_IDS = Object.freeze([
  "hours-popover",
  "notify-popover",
  "history-popover",
  "bg-popover",
  "ui-menu",
  "avatar-popover",
]);

/**
 * Returns `true` when any top-bar popover or menu is currently open.
 * @param {Document} [doc]
 */
export function hasOpenTopPopover(doc = document) {
  for (const id of TOP_POPOVER_IDS) {
    const el = doc.getElementById(id);
    if (el !== null && !el.hidden) return true;
  }
  return false;
}

/**
 * Returns `true` when `#ui-tooltip` for `target` should be suppressed because a top-bar popover
 * or menu is open (suppresses sibling `header.top` triggers and any tooltip whose computed box
 * intersects an open popover that does not contain `target`).
 * @param {Element | null} target
 * @param {{ left: number, top: number, right: number, bottom: number } | null} [tipRect]
 * @param {Document} [doc]
 */
export function shouldSuppressTooltipForOpenPopovers(target, tipRect = null, doc = document) {
  if (target === null) return false;
  if (
    hasOpenTopPopover(doc) &&
    typeof target.closest === "function" &&
    target.closest("header.top") !== null
  ) {
    return true;
  }
  if (tipRect === null) return false;
  /** @type {Element[]} */
  const openSurfaces = [];
  for (const id of TOP_POPOVER_IDS) {
    const el = doc.getElementById(id);
    if (el !== null && !el.hidden) openSurfaces.push(el);
  }
  const triageStack =
    typeof doc.querySelector === "function"
      ? doc.querySelector("#triage-dock .triage-stack")
      : null;
  if (triageStack !== null) openSurfaces.push(triageStack);
  for (const surf of openSurfaces) {
    if (typeof surf.contains === "function" && surf.contains(target)) continue;
    if (typeof surf.getBoundingClientRect !== "function") continue;
    const sr = surf.getBoundingClientRect();
    if (sr.width <= 0 || sr.height <= 0) continue;
    const ox = Math.min(tipRect.right, sr.right) - Math.max(tipRect.left, sr.left);
    const oy = Math.min(tipRect.bottom, sr.bottom) - Math.max(tipRect.top, sr.top);
    if (ox > 0 && oy > 0) return true;
  }
  return false;
}

/**
 * Returns `true` when `target` (or an enclosing control) currently has its own menu or panel
 * open (`aria-expanded="true"`), so its tooltip must stay hidden and never cover that surface.
 * @param {Element | null} target
 * @returns {boolean}
 */
export function isExpandedControl(target) {
  if (target === null) return false;
  if (target.getAttribute("aria-expanded") === "true") return true;
  return typeof target.closest === "function" && target.closest('[aria-expanded="true"]') !== null;
}

/**
 * Returns `true` when a `pointerdown` target lies outside `#triage-dock`, its top-bar triggers,
 * and higher-layer confirmation sheets launched from inside it.
 * @param {Element | null} target
 * @returns {boolean}
 */
export function shouldDismissTriageOutside(target) {
  if (target === null) return false;
  return target.closest(TRIAGE_KEEP_OPEN_SELECTOR) === null;
}

/**
 * Returns `true` when a captured `scroll` event on `scrollTarget` could move `activeTarget`
 * relative to the viewport (page-level scroll or a scrollable ancestor containing `activeTarget`),
 * while ignoring background scrolling in unrelated panes (#1182).
 * @param {EventTarget | null} scrollTarget
 * @param {Element | null} activeTarget
 * @param {Document} [doc]
 * @returns {boolean}
 */
export function shouldHideUiTooltipOnScroll(scrollTarget, activeTarget, doc = document) {
  if (activeTarget === null || scrollTarget === null) return false;
  if (scrollTarget === doc || scrollTarget === doc.documentElement || scrollTarget === doc.body) {
    return true;
  }
  return (
    typeof (/** @type {{ contains?: unknown }} */ (scrollTarget).contains) === "function" &&
    /** @type {Node} */ (scrollTarget).contains(activeTarget)
  );
}

/**
 * Computes fixed viewport coordinates and placement (`above` vs below) for `#ui-tooltip`.
 * Centers horizontally over `anchorRect` clamped within an 8px margin, and flips above when
 * placing below would clip or cover bottom-edge controls.
 * @param {{ left: number, top: number, right: number, bottom: number, width: number, height: number }} anchorRect
 * @param {{ width: number, height: number }} tipRect
 * @param {{ width: number, height: number }} viewport
 * @returns {{ left: number, top: number, above: boolean }}
 */
export function computeUiTooltipPosition(anchorRect, tipRect, viewport) {
  const pad = 8;
  const gap = 6;
  const tipW = tipRect.width > 0 ? tipRect.width : 180;
  const tipH = tipRect.height > 0 ? tipRect.height : 28;
  const anchorW =
    anchorRect.width > 0 ? anchorRect.width : Math.max(0, anchorRect.right - anchorRect.left);
  const idealLeft = anchorRect.left + anchorW / 2 - tipW / 2;
  const maxLeft = Math.max(pad, viewport.width - tipW - pad);
  const left = Math.round(Math.max(pad, Math.min(maxLeft, idealLeft)));

  const belowTop = anchorRect.bottom + gap;
  const aboveTop = anchorRect.top - tipH - gap;
  const fitsBelow = belowTop + tipH <= viewport.height - pad;
  const fitsAbove = aboveTop >= pad;
  if (!fitsBelow && fitsAbove) {
    return { left, top: Math.round(aboveTop), above: true };
  }
  const maxTop = Math.max(pad, viewport.height - tipH - pad);
  return { left, top: Math.round(Math.max(pad, Math.min(maxTop, belowTop))), above: false };
}

/**
 * @param {{
 *   page: any,
 *   el: (id: string) => HTMLElement,
 *   isOverlaySurface: boolean,
 *   saveNotifyPrefs: (patch: Record<string, unknown>) => void,
 *   onDesktopNotifyChange?: () => void,
 *   playNotificationChime: (urgent: boolean) => void,
 *   showLiveNudge: (cfg: any) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   recordHistory: (entry: { kind: "gov" | "seat" | "snooze", line: string, seat: string, summary: string, blockerKey?: string }) => void,
 *   draw: () => void,
 *   renderOverlay: (force?: boolean) => void,
 *   renderSeatDrawer: () => void,
 *   setQuietMode: (enabled: boolean) => void,
 *   closeHoursPopover?: () => void,
 *   collectBackgroundSummary?: () => ReturnType<typeof import("./graph.js").collectBackgroundTasks>,
 *   openSeatDrawer?: (seat: string, opts?: { line?: string }) => void,
 * }} deps
 */
export function createPopoversController(deps) {
  const { page, el } = deps;
  /** @type {HTMLElement | null} */
  let activeMenuTrigger = null;
  /** @type {{ seat: string, trigger: Element } | null} */
  let avatarPopState = null;
  let requestingDesktopPerm = false;

  function isPorcelainMenuOpen() {
    const menu = document.getElementById("ui-menu");
    return menu !== null && !menu.hidden;
  }

  /**
   * Positions a fixed popover anchored to `trigger`, flipping above near the bottom viewport edge,
   * clamping inside the viewport, and marking it visible.
   * @param {HTMLElement} panel
   * @param {Element} trigger
   * @param {{ fallbackWidth: number, fallbackHeight: number, gap: number, pad: number }} opts
   */
  function showAnchoredPopover(panel, trigger, opts) {
    panel.hidden = false;
    const r = trigger.getBoundingClientRect();
    const rectTop = typeof r.top === "number" ? r.top : 0;
    const rectBottom = typeof r.bottom === "number" ? r.bottom : rectTop;
    const rectLeft = typeof r.left === "number" ? r.left : 0;
    const winW = typeof window.innerWidth === "number" ? window.innerWidth : 1280;
    const winH = typeof window.innerHeight === "number" ? window.innerHeight : 800;
    const pr =
      typeof panel.getBoundingClientRect === "function" ? panel.getBoundingClientRect() : null;
    const panelW =
      panel.offsetWidth > 0
        ? panel.offsetWidth
        : pr !== null && pr.width > 0
          ? pr.width
          : opts.fallbackWidth;
    const panelH =
      panel.offsetHeight > 0
        ? panel.offsetHeight
        : pr !== null && pr.height > 0
          ? pr.height
          : opts.fallbackHeight;
    const { gap, pad } = opts;
    const above = rectBottom + gap + panelH > winH - pad && rectTop - gap - panelH >= pad;
    const rawTop = above ? rectTop - gap - panelH : rectBottom + gap;
    const left = Math.max(pad, Math.min(winW - panelW - pad, rectLeft));
    const top = Math.max(pad, Math.min(winH - panelH - pad, rawTop));
    panel.classList?.toggle("is-above", above);
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    panel.classList?.add("is-visible");
  }

  function closePorcelainMenu() {
    const menu = document.getElementById("ui-menu");
    if (menu !== null) {
      menu.classList?.remove("is-visible", "is-above");
      menu.hidden = true;
      menu.replaceChildren();
    }
    if (activeMenuTrigger !== null) {
      const prev = activeMenuTrigger;
      prev.classList?.remove("is-open");
      prev.setAttribute("aria-expanded", "false");
      activeMenuTrigger = null;
      if (activeTipTarget === prev) hideUiTooltip();
    }
  }

  /** @type {WeakMap<HTMLButtonElement, () => void>} */
  const menuHandlers = new WeakMap();

  /**
   * Populates/updates a single option button in place so keyboard focus stays intact on refresh.
   * @param {HTMLButtonElement} btn
   * @param {{ value: string, label: string, meta?: string, dot?: string, selected?: boolean, onSelect: () => void }} it
   */
  function syncMenuOption(btn, it) {
    btn.dataset["value"] = it.value;
    btn.className = `ui-menu-item${it.selected ? " is-selected" : ""}`;
    btn.setAttribute("aria-selected", String(Boolean(it.selected)));
    menuHandlers.set(btn, it.onSelect);
    /** @type {Node[]} */
    const children = [];
    if (it.dot) {
      const dot = document.createElement("span");
      dot.className = "ui-picker-dot";
      dot.style.background = it.dot;
      children.push(dot);
    }
    const textWrap = document.createElement("span");
    textWrap.className = "ui-menu-text";
    textWrap.append(t("span", it.label, { className: "ui-menu-lbl" }));
    if (it.meta) textWrap.append(t("span", it.meta, { className: "ui-menu-sub" }));
    children.push(textWrap);
    if (it.selected) {
      children.push(iconEl(document, "check", { size: 12, className: "ui-menu-chk" }));
    }
    btn.replaceChildren(...children);
  }

  /**
   * Creates a listbox option button whose click handler always runs the latest callback.
   * @param {{ value: string, label: string, meta?: string, dot?: string, selected?: boolean, onSelect: () => void }} it
   */
  function makeMenuOption(it) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.role = "option";
    btn.addEventListener("click", () => {
      const handler = menuHandlers.get(btn);
      closePorcelainMenu();
      handler?.();
    });
    syncMenuOption(btn, it);
    return btn;
  }

  /**
   * Reconciles listbox options inside `#ui-menu` keyed by `it.value`, keeping existing DOM nodes
   * (and keyboard focus) intact across async refreshes.
   * @param {HTMLElement} menu
   * @param {{ value: string, label: string, meta?: string, dot?: string, selected?: boolean, onSelect: () => void }[]} items
   * @param {HTMLElement | null} [trigger]
   */
  function fillPorcelainMenu(menu, items, trigger = null) {
    const rawActive = document.activeElement;
    const activeEl =
      rawActive !== null &&
      rawActive !== undefined &&
      typeof rawActive === "object" &&
      typeof menu.contains === "function" &&
      menu.contains(rawActive)
        ? /** @type {HTMLElement} */ (rawActive)
        : null;
    const focusedVal = activeEl?.dataset?.["value"] ?? null;

    /** @type {Map<string, HTMLButtonElement>} */
    const existing = new Map();
    for (const ch of [...menu.children]) {
      const btn = /** @type {HTMLButtonElement} */ (ch);
      if (btn.role === "option" && typeof btn.dataset?.["value"] === "string") {
        existing.set(btn.dataset["value"], btn);
      } else {
        ch.remove();
      }
    }

    /** @type {HTMLButtonElement[]} */
    const ordered = [];
    const keepValues = new Set();
    for (const it of items) {
      keepValues.add(it.value);
      const prev = existing.get(it.value);
      if (prev !== undefined) {
        syncMenuOption(prev, it);
        ordered.push(prev);
      } else {
        ordered.push(makeMenuOption(it));
      }
    }

    for (const [val, btn] of existing) {
      if (!keepValues.has(val)) btn.remove();
    }

    // Move or insert only nodes that are not already in the right slot to avoid blurring focus.
    ordered.forEach((btn, idx) => {
      const atIdx = menu.children[idx];
      if (atIdx !== btn) {
        if (typeof menu.insertBefore === "function") menu.insertBefore(btn, atIdx ?? null);
        else menu.append(btn);
      }
    });

    if (focusedVal !== null) {
      const kept = keepValues.has(focusedVal)
        ? (ordered.find((b) => b.dataset?.["value"] === focusedVal) ?? null)
        : null;
      if (kept !== null) {
        if (document.activeElement !== kept && typeof kept.focus === "function") kept.focus();
      } else {
        const fallback = ordered[0] ?? trigger;
        if (fallback !== null && typeof fallback.focus === "function") fallback.focus();
      }
    }
  }

  /**
   * Opens a floating listbox menu anchored to `trigger` (toggles closed if already open for it).
   * @param {HTMLElement} trigger
   * @param {{ value: string, label: string, meta?: string, dot?: string, selected?: boolean, onSelect: () => void }[]} items
   */
  function openPorcelainMenu(trigger, items) {
    const menu = document.getElementById("ui-menu");
    if (menu === null) return;
    if (activeMenuTrigger === trigger && !menu.hidden) {
      closePorcelainMenu();
      return;
    }
    closePorcelainMenu();
    activeMenuTrigger = trigger;
    trigger.classList?.add("is-open");
    trigger.setAttribute("aria-expanded", "true");
    hideUiTooltip();
    fillPorcelainMenu(menu, items, trigger);
    showAnchoredPopover(menu, trigger, {
      fallbackWidth: 220,
      fallbackHeight: 232,
      gap: 6,
      pad: 8,
    });
  }

  /**
   * Refreshes an already-open menu owned by `trigger` without toggling or reopening it.
   * Returns `true` if the menu was still open for `trigger` and updated in place.
   * @param {HTMLElement} trigger
   * @param {{ value: string, label: string, meta?: string, dot?: string, selected?: boolean, onSelect: () => void }[]} items
   */
  function updatePorcelainMenu(trigger, items) {
    const menu = document.getElementById("ui-menu");
    if (menu === null || menu.hidden || activeMenuTrigger !== trigger) return false;
    fillPorcelainMenu(menu, items, trigger);
    showAnchoredPopover(menu, trigger, {
      fallbackWidth: 220,
      fallbackHeight: 232,
      gap: 6,
      pad: 8,
    });
    return true;
  }

  function isAvatarPopoverOpen() {
    const pop = document.getElementById("avatar-popover");
    return pop !== null && !pop.hidden;
  }

  function closeAvatarPopover() {
    const pop = document.getElementById("avatar-popover");
    if (pop !== null) {
      pop.classList?.remove("is-visible", "is-above");
      pop.hidden = true;
      pop.replaceChildren();
    }
    if (avatarPopState !== null) {
      const prevTrigger = avatarPopState.trigger;
      prevTrigger.classList?.remove("is-open");
      prevTrigger.setAttribute("aria-expanded", "false");
      avatarPopState = null;
      if (activeTipTarget === prevTrigger) hideUiTooltip();
    }
  }

  function renderAvatarPopoverBody() {
    const pop = document.getElementById("avatar-popover");
    if (pop === null || avatarPopState === null) return;
    const { seat } = avatarPopState;
    const line = page.line ?? "";
    const cur = getSeatAvatar(seat, { line });
    const activeSkin = AVATAR_SKINS.find((sk) => sk.id === cur.skin)?.name ?? cur.skin;
    const activeHat = AVATAR_HATS.find((h) => h.id === cur.hat)?.name ?? cur.hat;
    const activeEye = AVATAR_EYEWEAR.find((ey) => ey.id === cur.eyewear)?.name ?? cur.eyewear;
    pop.replaceChildren();

    const head = document.createElement("div");
    head.className = "avp-head";
    const idWrap = document.createElement("div");
    idWrap.className = "avp-id";
    const metaWrap = document.createElement("div");
    metaWrap.className = "avp-meta";
    metaWrap.append(
      t("span", `@${seat}`, { className: "avp-name" }),
      t("span", `${cur.roleZh} · ${cur.shapeName}`, { className: "avp-sub" }),
    );
    idWrap.append(createAvatarMedallion(document, cur, { size: 28 }), metaWrap);
    const acts = document.createElement("div");
    acts.className = "avp-head-acts";
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "avp-reset";
    resetBtn.textContent = "Reset";
    resetBtn.addEventListener("click", () => {
      resetSeatAvatarOverride(line, seat);
      renderAvatarPopoverBody();
      deps.draw();
      if (page.queueSeat !== null) deps.renderSeatDrawer();
    });
    acts.append(resetBtn);
    head.append(idWrap, acts);
    pop.append(head);

    /** @param {string} label @param {string} val @param {HTMLElement} content */
    const addSection = (label, val, content) => {
      const sec = document.createElement("div");
      sec.className = "avp-sec";
      const lbl = document.createElement("div");
      lbl.className = "avp-lbl";
      lbl.append(t("span", label), t("span", val, { className: "avp-lbl-val" }));
      sec.append(lbl, content);
      pop.append(sec);
    };

    const skinRow = document.createElement("div");
    skinRow.className = "avp-skins";
    for (const sk of AVATAR_SKINS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `avp-skin${cur.skin === sk.id ? " is-on" : ""}`;
      b.title = sk.name;
      b.setAttribute("aria-label", `Color: ${sk.name}`);
      b.setAttribute("aria-pressed", String(cur.skin === sk.id));
      b.style.background = sk.hex;
      if (sk.rim) b.style.borderColor = sk.rim;
      b.addEventListener("click", () => {
        setSeatAvatarOverride(line, seat, { skin: sk.id });
        renderAvatarPopoverBody();
        deps.draw();
        if (page.queueSeat !== null) deps.renderSeatDrawer();
      });
      skinRow.append(b);
    }
    addSection("Color", activeSkin, skinRow);

    const hatRow = document.createElement("div");
    hatRow.className = "avp-chips";
    for (const h of AVATAR_HATS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `avp-chip${cur.hat === h.id ? " is-on" : ""}`;
      b.setAttribute("aria-pressed", String(cur.hat === h.id));
      b.textContent = h.name;
      b.addEventListener("click", () => {
        setSeatAvatarOverride(line, seat, { hat: h.id });
        renderAvatarPopoverBody();
        deps.draw();
        if (page.queueSeat !== null) deps.renderSeatDrawer();
      });
      hatRow.append(b);
    }
    addSection("Hat", activeHat, hatRow);

    const eyeRow = document.createElement("div");
    eyeRow.className = "avp-chips";
    for (const ey of AVATAR_EYEWEAR) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `avp-chip${cur.eyewear === ey.id ? " is-on" : ""}`;
      b.setAttribute("aria-pressed", String(cur.eyewear === ey.id));
      b.textContent = ey.name;
      b.addEventListener("click", () => {
        setSeatAvatarOverride(line, seat, { eyewear: ey.id });
        renderAvatarPopoverBody();
        deps.draw();
        if (page.queueSeat !== null) deps.renderSeatDrawer();
      });
      eyeRow.append(b);
    }
    addSection("Eyewear", activeEye, eyeRow);
  }

  /** @param {string} seat @param {Element} trigger */
  function openAvatarPopover(seat, trigger) {
    const pop = document.getElementById("avatar-popover");
    if (pop === null) return;
    if (avatarPopState?.seat === seat && avatarPopState.trigger === trigger && !pop.hidden) {
      closeAvatarPopover();
      return;
    }
    closeAllTopPopovers();
    avatarPopState = { seat, trigger };
    trigger.classList?.add("is-open");
    trigger.setAttribute("aria-expanded", "true");
    hideUiTooltip();
    renderAvatarPopoverBody();
    showAnchoredPopover(pop, trigger, {
      fallbackWidth: 284,
      fallbackHeight: 240,
      gap: 8,
      pad: 12,
    });
  }

  /** @type {HTMLElement | null} */
  let activeTipTarget = null;

  /** @param {HTMLElement | null} node */
  function restoreTipTitle(node) {
    if (node === null) return;
    const saved = node.dataset["uiTip"];
    if (saved !== undefined) {
      // Unless it was given other words meanwhile, by a click or re-render: those stay.
      if (node.getAttribute("title") === null) {
        node.setAttribute("title", saved);
      }
      delete node.dataset["uiTip"];
    }
  }

  function hideUiTooltip() {
    restoreTipTitle(activeTipTarget);
    activeTipTarget = null;
    const tip = document.getElementById("ui-tooltip");
    if (tip !== null) {
      tip.classList.remove("is-visible", "is-above");
      tip.hidden = true;
    }
  }

  /**
   * Suppresses both `#ui-tooltip` and the browser's native `title` tooltip while the pointer rests
   * on a control whose own menu or panel is open (`aria-expanded="true"`).
   * @param {HTMLElement} target
   */
  function suppressTipOnExpanded(target) {
    if (activeTipTarget !== null && activeTipTarget !== target) {
      restoreTipTitle(activeTipTarget);
    }
    const attrTitle = target.getAttribute("title");
    if (attrTitle !== null) {
      target.dataset["uiTip"] = attrTitle;
      target.removeAttribute("title");
    }
    activeTipTarget = target;
    const tip = document.getElementById("ui-tooltip");
    if (tip !== null) {
      tip.classList.remove("is-visible", "is-above");
      tip.hidden = true;
    }
  }

  /** @param {HTMLElement} target */
  function showUiTooltip(target) {
    const tip = document.getElementById("ui-tooltip");
    if (tip === null) return;
    if (isExpandedControl(target) || shouldSuppressTooltipForOpenPopovers(target, null, document)) {
      suppressTipOnExpanded(target);
      return;
    }
    if (activeTipTarget !== null && activeTipTarget !== target) {
      restoreTipTitle(activeTipTarget);
      activeTipTarget = null;
    }
    const attrTitle = target.getAttribute("title");
    const raw = attrTitle !== null ? attrTitle : (target.dataset["uiTip"] ?? "");
    if (!raw) {
      hideUiTooltip();
      return;
    }
    if (attrTitle !== null) {
      target.dataset["uiTip"] = raw;
      target.removeAttribute("title");
    }
    activeTipTarget = target;
    tip.textContent = visible(raw);
    tip.classList.remove("is-above", "is-visible");
    tip.hidden = false;
    const r = target.getBoundingClientRect();
    const tr = tip.getBoundingClientRect();
    const pos = computeUiTooltipPosition(r, tr, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    const tipW = tr.width > 0 ? tr.width : 180;
    const tipH = tr.height > 0 ? tr.height : 28;
    if (
      shouldSuppressTooltipForOpenPopovers(
        target,
        { left: pos.left, top: pos.top, right: pos.left + tipW, bottom: pos.top + tipH },
        document,
      )
    ) {
      suppressTipOnExpanded(target);
      return;
    }
    tip.style.left = `${pos.left}px`;
    tip.style.top = `${pos.top}px`;
    tip.classList.toggle("is-above", pos.above);
    tip.classList.add("is-visible");
  }

  function wireGlobalTooltips() {
    if (document.getElementById("ui-tooltip") === null) return;
    document.addEventListener("pointerover", (e) => {
      if (e.pointerType === "touch") return;
      const elNode = e.target instanceof Element ? e.target : null;
      const target = elNode !== null ? elNode.closest("[title], [data-ui-tip]") : null;
      if (!(target instanceof HTMLElement)) {
        if (activeTipTarget !== null) hideUiTooltip();
        return;
      }
      if (
        isExpandedControl(target) ||
        shouldSuppressTooltipForOpenPopovers(target, null, document)
      ) {
        suppressTipOnExpanded(target);
        return;
      }
      if (target === activeTipTarget) {
        const tip = document.getElementById("ui-tooltip");
        if (tip?.hidden || target.getAttribute("title") !== null) showUiTooltip(target);
        return;
      }
      showUiTooltip(target);
    });
    document.addEventListener("pointerout", (e) => {
      if (activeTipTarget === null) return;
      const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
      if (related !== null && activeTipTarget.contains(related)) return;
      hideUiTooltip();
    });
    document.addEventListener("pointerdown", () => hideUiTooltip(), true);
    document.addEventListener(
      "scroll",
      (e) => {
        if (shouldHideUiTooltipOnScroll(e.target, activeTipTarget, document)) hideUiTooltip();
      },
      true,
    );
    if (typeof window.addEventListener === "function") {
      window.addEventListener("blur", () => hideUiTooltip());
      window.addEventListener("resize", () => hideUiTooltip());
      window.addEventListener("keydown", () => hideUiTooltip());
    }
  }

  function closeHistoryPopover() {
    page.historyPopoverOpen = false;
    el("history-popover").hidden = true;
    const btn = el("history-toggle-btn");
    btn.setAttribute("aria-expanded", "false");
    if (activeTipTarget === btn) hideUiTooltip();
  }

  function closeNotifyPopover() {
    page.notifyPopoverOpen = false;
    el("notify-popover").hidden = true;
    const btn = el("notify-toggle-btn");
    btn.setAttribute("aria-expanded", "false");
    if (activeTipTarget === btn) hideUiTooltip();
  }

  function isBackgroundPopoverOpen() {
    return page.bgPopoverOpen === true && !el("bg-popover").hidden;
  }

  /** @param {{ restoreFocus?: boolean }} [opts] */
  function closeBackgroundPopover(opts = {}) {
    const wasOpen = page.bgPopoverOpen === true || !el("bg-popover").hidden;
    page.bgPopoverOpen = false;
    el("bg-popover").hidden = true;
    const btn = document.getElementById("bg-pill");
    if (btn !== null) {
      btn.setAttribute("aria-expanded", "false");
      if (activeTipTarget === btn) hideUiTooltip();
      if (wasOpen && opts.restoreFocus === true && !btn.hidden) {
        btn.focus();
      }
    }
  }

  function renderBackgroundPopover() {
    const pop = el("bg-popover");
    if (!page.bgPopoverOpen) {
      pop.hidden = true;
      return;
    }
    const data = deps.collectBackgroundSummary?.() ?? {
      activeCount: 0,
      pausedCount: 0,
      totalCount: 0,
      seats: [],
    };
    if (data.totalCount === 0 || data.seats.length === 0) {
      closeBackgroundPopover();
      return;
    }
    hideUiTooltip();
    pop.hidden = false;

    const head = document.createElement("div");
    head.className = "bg-pop-head";
    const titleEl = document.createElement("div");
    titleEl.className = "bg-pop-title";
    titleEl.append(iconEl(document, "cloud", { size: 13 }), t("span", "Background tasks"));
    const countParts = [];
    if (data.activeCount > 0) countParts.push(`${data.activeCount} running`);
    if (data.pausedCount > 0) countParts.push(`${data.pausedCount} paused`);
    head.append(titleEl, t("span", countParts.join(" · "), { className: "bg-pop-sub" }));

    const cards = data.seats.map((s) => {
      const card = document.createElement("div");
      card.className = "bg-seat-card";
      card.dataset["bgSeat"] = `${s.line}:${s.seat}`;

      const sHead = document.createElement("div");
      sHead.className = "bg-seat-head";
      const label = s.title ? `${s.title} (@${s.seat})` : `@${s.seat}`;
      sHead.append(
        t("span", label, { className: "bg-seat-name" }),
        t("span", s.line, { className: "bg-seat-meta" }),
      );
      if (deps.openSeatDrawer !== undefined) {
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "btn-subtle sm bg-seat-open";
        openBtn.textContent = "Open seat";
        openBtn.addEventListener("click", () => {
          closeBackgroundPopover();
          deps.openSeatDrawer?.(s.seat, { line: s.line });
        });
        sHead.append(openBtn);
      }
      card.append(sHead);

      if (s.bg.items.length > 0) {
        const list = document.createElement("div");
        list.className = "bg-item-list";
        for (const it of s.bg.items) {
          const row = document.createElement("div");
          row.className = `bg-item-row${it.paused ? " is-paused" : ""}`;
          const main = document.createElement("div");
          main.className = "bg-item-main";
          const top = document.createElement("div");
          top.className = "bg-item-top";
          const kindTag = t("span", it.paused ? "paused" : it.kind, {
            className: `bg-kind-tag${it.paused ? " is-paused" : it.kind === "subagent" ? " is-subagent" : it.kind === "cron" ? " is-cron" : ""}`,
          });
          top.append(kindTag, t("span", it.label, { className: "bg-item-lbl" }));
          main.append(top);
          if (it.detail !== null && it.detail !== "") {
            main.append(t("span", it.detail, { className: "bg-item-detail" }));
          }
          row.append(main);
          list.append(row);
        }
        card.append(list);
      } else if (s.bg.summary) {
        card.append(t("span", s.bg.summary, { className: "bg-item-detail" }));
      }
      return card;
    });

    pop.replaceChildren(head, ...cards);
  }

  /** @param {"history" | "notify" | "bg" | "hours" | null} [keep] */
  function closeAllTopPopovers(keep = null) {
    closePorcelainMenu();
    closeAvatarPopover();
    if (keep !== "history") closeHistoryPopover();
    if (keep !== "notify") closeNotifyPopover();
    if (keep !== "bg") closeBackgroundPopover();
    if (keep !== "hours") deps.closeHoursPopover?.();
  }

  function syncHistoryDot() {
    const btn = el("history-toggle-btn");
    const hasSnoozed = activeSnoozeEntries(page.snoozedUntil).length > 0;
    btn.classList.toggle("has-dot", page.decisionHistory.length > 0 || hasSnoozed);
  }

  function renderHistoryPopover() {
    const pop = el("history-popover");
    if (!page.historyPopoverOpen) {
      pop.hidden = true;
      return;
    }
    hideUiTooltip();
    pop.hidden = false;
    const head = document.createElement("div");
    head.className = "rv-pop-head";
    head.append(t("strong", "Session activity & snoozed"));
    const snoozed = activeSnoozeEntries(page.snoozedUntil);
    if (snoozed.length > 0) {
      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "btn-subtle sm";
      restoreBtn.textContent = `Restore snoozed (${snoozed.length})`;
      restoreBtn.addEventListener("click", () => {
        unsnoozeAllBlockers();
        renderHistoryPopover();
      });
      head.append(restoreBtn);
    }
    const body = document.createElement("div");
    body.className = "rv-pop-list";
    if (page.decisionHistory.length === 0) {
      body.append(t("div", "No actions in this session yet", { className: "rv-empty" }));
    } else {
      /** @type {Record<import("./notify.js").HistoryKind, string>} */
      const labels = { gov: "Gov", seat: "Seat", snooze: "Snooze" };
      /** @type {import("./notify.js").DecisionHistoryEntry[]} */
      const latest = page.decisionHistory.slice(0, 20);
      for (const h of latest) {
        const row = document.createElement("div");
        row.className = "hist-row";
        row.append(
          t("span", formatHistoryTime(h.ts), { className: "hist-time" }),
          t("span", labels[h.kind], { className: `hist-tag is-${h.kind}` }),
          t("span", `@${h.seat} · ${h.summary}`, { className: "hist-main" }),
        );
        body.append(row);
      }
    }
    pop.replaceChildren(head, body);
  }

  function renderNotifyPopover() {
    const pop = el("notify-popover");
    if (!page.notifyPopoverOpen) {
      pop.hidden = true;
      return;
    }
    hideUiTooltip();
    pop.hidden = false;
    const prefs = page.notifyPrefs;
    const perm = getDesktopNotificationPermission();
    const desktopDenied = perm === "denied";
    const desktopUnsupported = perm === "unsupported";
    const desktopUnavailable = desktopDenied || desktopUnsupported;
    const head = document.createElement("div");
    head.className = "rv-pop-head";
    head.append(t("strong", "Notifications"));

    /**
     * @param {string} label
     * @param {boolean} checked
     * @param {(v: boolean) => void} onChange
     * @param {{ disabled?: boolean, dataKey?: string }} [opts]
     */
    const mkToggle = (label, checked, onChange, opts = {}) => {
      const row = document.createElement("label");
      row.className = opts.disabled ? "np-row is-disabled" : "np-row";
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = checked;
      chk.disabled = Boolean(opts.disabled);
      if (opts.dataKey) chk.dataset["notifyPref"] = opts.dataKey;
      chk.addEventListener("change", () => onChange(chk.checked));
      row.append(chk, t("span", label));
      return row;
    };

    /**
     * @param {"desktop" | "forYouDesktop"} prefKey
     * @param {boolean} nextChecked
     */
    const handleDesktopToggle = (prefKey, nextChecked) => {
      if (!nextChecked) {
        deps.saveNotifyPrefs({ [prefKey]: false });
        deps.onDesktopNotifyChange?.();
        if (page.notifyPopoverOpen) renderNotifyPopover();
        return;
      }
      const current = getDesktopNotificationPermission();
      if (current === "granted") {
        deps.saveNotifyPrefs({ [prefKey]: true });
        deps.onDesktopNotifyChange?.();
        if (page.notifyPopoverOpen) renderNotifyPopover();
        return;
      }
      if (current === "denied" || current === "unsupported") {
        deps.saveNotifyPrefs({ desktop: false, forYouDesktop: false });
        deps.onDesktopNotifyChange?.();
        if (page.notifyPopoverOpen) renderNotifyPopover();
        return;
      }
      if (requestingDesktopPerm) return;
      requestingDesktopPerm = true;
      if (page.notifyPopoverOpen) renderNotifyPopover();
      void requestDesktopNotificationPermission().then((res) => {
        requestingDesktopPerm = false;
        if (res === "granted") {
          deps.saveNotifyPrefs({ [prefKey]: true });
        } else if (res === "denied") {
          deps.saveNotifyPrefs({ desktop: false, forYouDesktop: false });
        } else {
          deps.saveNotifyPrefs({ [prefKey]: false });
        }
        deps.onDesktopNotifyChange?.();
        if (page.notifyPopoverOpen) renderNotifyPopover();
      });
    };

    const body = document.createElement("div");
    body.className = "np-body";
    body.append(
      mkToggle("Sound chime (Web Audio)", prefs.sound, (v) => deps.saveNotifyPrefs({ sound: v }), {
        dataKey: "sound",
      }),
      mkToggle(
        "Desktop notifications (background only)",
        !desktopUnavailable && perm === "granted" && Boolean(prefs.desktop),
        (v) => handleDesktopToggle("desktop", v),
        { disabled: desktopUnavailable || requestingDesktopPerm, dataKey: "desktop" },
      ),
      mkToggle(
        "Notify me when a session asks me something (without its text)",
        !desktopUnavailable && perm === "granted" && Boolean(prefs.forYouDesktop),
        (v) => handleDesktopToggle("forYouDesktop", v),
        { disabled: desktopUnavailable || requestingDesktopPerm, dataKey: "forYouDesktop" },
      ),
    );
    if (desktopDenied) {
      const permNote = document.createElement("div");
      permNote.className = "np-perm-note is-denied";
      permNote.setAttribute("role", "status");
      permNote.dataset["permState"] = "denied";
      permNote.append(
        iconEl(document, "alert", { size: 13, className: "np-perm-ic" }),
        t(
          "span",
          "Browser blocked notifications for this site. Allow notifications in your browser's site settings to turn these on.",
        ),
      );
      body.append(permNote);
    } else if (desktopUnsupported) {
      const permNote = document.createElement("div");
      permNote.className = "np-perm-note is-unsupported";
      permNote.setAttribute("role", "status");
      permNote.dataset["permState"] = "unsupported";
      permNote.append(t("span", "Desktop notifications are not supported in this browser."));
      body.append(permNote);
    }
    body.append(
      mkToggle("Overdue reminder (SLA)", prefs.sla, (v) => deps.saveNotifyPrefs({ sla: v }), {
        dataKey: "sla",
      }),
    );
    const testRow = document.createElement("div");
    testRow.className = "np-tests";
    const mkTest = (/** @type {string} */ label, /** @type {() => void} */ fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn-subtle sm";
      b.textContent = label;
      b.addEventListener("click", fn);
      return b;
    };
    testRow.append(
      mkTest("Test question ?", () => {
        deps.playNotificationChime(false);
        deps.showLiveNudge({
          tone: "question",
          priority: "P1",
          seat: "seat",
          title: "Preview: waiting for input",
        });
      }),
      mkTest("Test alert !", () => {
        deps.playNotificationChime(true);
        deps.showLiveNudge({
          tone: "alert",
          priority: "P0",
          seat: "seat",
          title: "Preview: urgent blocker",
          sticky: true,
        });
      }),
    );
    body.append(testRow);
    pop.replaceChildren(head, body);
  }

  /** @param {string} key @param {string} seat @param {string} line @param {string} detail */
  function snoozeBlocker(key, seat, line, detail) {
    snoozeKey(page.snoozedUntil, key);
    deps.recordHistory({
      kind: "snooze",
      line,
      seat,
      summary: `Snoozed 15m: ${detail.slice(0, 48)}`,
      blockerKey: key,
    });
    syncHistoryDot();
    deps.showReceipt(`Snoozed @${seat} for 15 minutes`);
    el("triage-dock").removeAttribute("data-sig");
    deps.draw();
    if (deps.isOverlaySurface) deps.renderOverlay(true);
  }

  function unsnoozeAllBlockers() {
    page.snoozedUntil.clear();
    syncHistoryDot();
    el("triage-dock").removeAttribute("data-sig");
    deps.draw();
    if (deps.isOverlaySurface) deps.renderOverlay(true);
  }

  return {
    isPorcelainMenuOpen,
    isAvatarPopoverOpen,
    isBackgroundPopoverOpen,
    closePorcelainMenu,
    openPorcelainMenu,
    updatePorcelainMenu,
    closeAvatarPopover,
    openAvatarPopover,
    hideUiTooltip,
    wireGlobalTooltips,
    shouldDismissTriageOutside,
    closeAllTopPopovers,
    closeHistoryPopover,
    closeNotifyPopover,
    closeBackgroundPopover,
    renderHistoryPopover,
    renderNotifyPopover,
    renderBackgroundPopover,
    syncHistoryDot,
    snoozeBlocker,
    unsnoozeAllBlockers,
  };
}
