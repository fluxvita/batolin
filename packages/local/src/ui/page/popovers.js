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
import { activeSnoozeEntries, formatHistoryTime, snoozeKey } from "./notify.js";
import { textElement, visible } from "./text.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/**
 * @param {{
 *   page: any,
 *   el: (id: string) => HTMLElement,
 *   isOverlaySurface: boolean,
 *   saveNotifyPrefs: (patch: Record<string, unknown>) => void,
 *   playNotificationChime: (urgent: boolean) => void,
 *   showLiveNudge: (cfg: any) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   recordHistory: (entry: { kind: "gov" | "seat" | "snooze", line: string, seat: string, summary: string, blockerKey?: string }) => void,
 *   draw: () => void,
 *   renderOverlay: (force?: boolean) => void,
 *   renderSeatDrawer: () => void,
 *   setQuietMode: (enabled: boolean) => void,
 * }} deps
 */
export function createPopoversController(deps) {
  const { page, el } = deps;
  /** @type {HTMLElement | null} */
  let activeMenuTrigger = null;
  /** @type {{ seat: string, trigger: Element } | null} */
  let avatarPopState = null;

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
      activeMenuTrigger.classList?.remove("is-open");
      activeMenuTrigger.setAttribute("aria-expanded", "false");
      activeMenuTrigger = null;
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
      avatarPopState.trigger.classList?.remove("is-open");
      avatarPopState = null;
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
    renderAvatarPopoverBody();
    showAnchoredPopover(pop, trigger, {
      fallbackWidth: 284,
      fallbackHeight: 240,
      gap: 8,
      pad: 12,
    });
  }

  function hideUiTooltip() {
    const tip = document.getElementById("ui-tooltip");
    if (tip !== null) tip.hidden = true;
  }

  function wireGlobalTooltips() {
    const tip = document.getElementById("ui-tooltip");
    if (tip === null) return;
    document.addEventListener(
      "pointerenter",
      (e) => {
        const target = e.target instanceof Element ? e.target.closest("[title]") : null;
        if (!(target instanceof HTMLElement)) return;
        const raw = target.getAttribute("title") ?? "";
        if (!raw) return;
        target.dataset["uiTip"] = raw;
        target.removeAttribute("title");
        tip.textContent = visible(raw);
        tip.hidden = false;
        const r = target.getBoundingClientRect();
        tip.style.left = `${Math.max(8, Math.min(window.innerWidth - 260, r.left))}px`;
        tip.style.top = `${Math.min(window.innerHeight - 40, r.bottom + 6)}px`;
      },
      true,
    );
    document.addEventListener(
      "pointerleave",
      (e) => {
        const target = e.target instanceof Element ? e.target.closest("[data-ui-tip]") : null;
        if (target instanceof HTMLElement && target.dataset["uiTip"]) {
          // Unless it was given other words meanwhile, by a click say: those stay.
          if (target.getAttribute("title") === null) {
            target.setAttribute("title", target.dataset["uiTip"]);
          }
          delete target.dataset["uiTip"];
        }
        hideUiTooltip();
      },
      true,
    );
  }

  function closeHistoryPopover() {
    page.historyPopoverOpen = false;
    el("history-popover").hidden = true;
    el("history-toggle-btn").setAttribute("aria-expanded", "false");
  }

  function closeNotifyPopover() {
    page.notifyPopoverOpen = false;
    el("notify-popover").hidden = true;
    el("notify-toggle-btn").setAttribute("aria-expanded", "false");
  }

  function closeBackgroundPopover() {
    page.bgPopoverOpen = false;
    el("bg-popover").hidden = true;
  }

  /** @param {"history" | "notify" | "bg" | null} [keep] */
  function closeAllTopPopovers(keep = null) {
    closePorcelainMenu();
    closeAvatarPopover();
    if (keep !== "history") closeHistoryPopover();
    if (keep !== "notify") closeNotifyPopover();
    if (keep !== "bg") closeBackgroundPopover();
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
    pop.hidden = false;
    const prefs = page.notifyPrefs;
    const head = document.createElement("div");
    head.className = "rv-pop-head";
    head.append(t("strong", "Notifications"));

    const mkToggle = (
      /** @type {string} */ label,
      /** @type {boolean} */ checked,
      /** @type {(v: boolean) => void} */ onChange,
    ) => {
      const row = document.createElement("label");
      row.className = "np-row";
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = checked;
      chk.addEventListener("change", () => onChange(chk.checked));
      row.append(chk, t("span", label));
      return row;
    };

    const body = document.createElement("div");
    body.className = "np-body";
    body.append(
      mkToggle("Sound chime (Web Audio)", prefs.sound, (v) => deps.saveNotifyPrefs({ sound: v })),
      mkToggle("Desktop notifications (background only)", prefs.desktop, (v) => {
        if (v && typeof Notification !== "undefined" && Notification.permission === "default") {
          void Notification.requestPermission();
        }
        deps.saveNotifyPrefs({ desktop: v });
      }),
      mkToggle(
        "Notify me when a session asks me something (without its text)",
        Boolean(prefs.forYouDesktop),
        (v) => {
          if (v && typeof Notification !== "undefined" && Notification.permission === "default") {
            void Notification.requestPermission();
          }
          deps.saveNotifyPrefs({ forYouDesktop: v });
        },
      ),
      mkToggle("Overdue reminder (SLA)", prefs.sla, (v) => deps.saveNotifyPrefs({ sla: v })),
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
    closePorcelainMenu,
    openPorcelainMenu,
    updatePorcelainMenu,
    closeAvatarPopover,
    openAvatarPopover,
    hideUiTooltip,
    wireGlobalTooltips,
    closeAllTopPopovers,
    closeHistoryPopover,
    closeNotifyPopover,
    closeBackgroundPopover,
    renderHistoryPopover,
    renderNotifyPopover,
    syncHistoryDot,
    snoozeBlocker,
    unsnoozeAllBlockers,
  };
}
