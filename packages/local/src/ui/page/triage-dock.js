// Floating multi-decision triage dock (#triage-dock).

import { prefersReducedMotion, te } from "./canvas-shared.js";
import { clip, formatSeatHeading, hostCapabilities, seatDisplayInfo } from "./graph.js";
import { getLanguage } from "./i18n.js";
import { iconEl } from "./icons.js";
import { isElsewhereUnnamed } from "./not-delivered.js";
import { quoted, visible } from "./text.js";
import { agoText, attentionItems, formatExpiryShort } from "./threads.js";
import { t as say } from "./words-board.js";

/** @type {WeakMap<Element, () => void>} */
const pillToggleHandlers = new WeakMap();
/** @type {WeakMap<HTMLElement, { timerId: ReturnType<typeof setTimeout>, hideDock: boolean }>} */
const triageCloseState = new WeakMap();

/** @param {HTMLElement} dockEl */
function cancelTriageClose(dockEl) {
  const pending = triageCloseState.get(dockEl);
  if (pending !== undefined) {
    clearTimeout(pending.timerId);
    triageCloseState.delete(dockEl);
  }
}

/** @returns {boolean} */
function canAnimateTriageClose() {
  return (
    !prefersReducedMotion() &&
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function"
  );
}

/**
 * Collapses any visible `.triage-stack` with a quick center-inward fold before removing it.
 * @param {HTMLElement} dockEl
 * @param {HTMLElement | undefined} keepPill
 * @param {boolean} hideDockAfter
 * @returns {boolean} true if a closing animation was scheduled or is already running
 */
function closeTriageStackAnimated(dockEl, keepPill, hideDockAfter) {
  const stack = [...dockEl.children].find((c) => c.classList?.contains("triage-stack"));
  if (stack === undefined || !canAnimateTriageClose()) {
    cancelTriageClose(dockEl);
    for (const ch of [...dockEl.children]) {
      if (ch !== keepPill) ch.remove();
    }
    if (hideDockAfter) dockEl.hidden = true;
    return false;
  }
  const existing = triageCloseState.get(dockEl);
  if (existing !== undefined && stack.classList?.contains("is-closing")) {
    existing.hideDock = hideDockAfter;
    return true;
  }
  cancelTriageClose(dockEl);
  stack.classList?.add("is-closing");
  const state = {
    hideDock: hideDockAfter,
    timerId: setTimeout(() => {
      const cur = triageCloseState.get(dockEl);
      if (cur !== state) return;
      triageCloseState.delete(dockEl);
      if (stack.classList?.contains("is-closing")) {
        stack.remove();
        if (state.hideDock) dockEl.hidden = true;
      }
    }, 155),
  };
  triageCloseState.set(dockEl, state);
  return true;
}

/**
 * Floating Multi-Decision Triage Deck (`#triage-dock`).
 * @param {{
 *   doc: Document,
 *   dockEl: HTMLElement,
 *   needsPill: HTMLButtonElement,
 *   forYouPill?: HTMLButtonElement | null,
 *   objects: Map<string, Record<string, unknown>>,
 *   threads: Map<string, import("./threads.js").Thread>,
 *   localDevice: string,
 *   me?: string,
 *   localAccounts?: readonly Record<string, unknown>[],
 *   adapters?: readonly unknown[],
 *   archivedAlerts: Set<string>,
 *   otherLineBlockers: { line: string, seat: string, kind: string, detail: string }[],
 *   inbox?: import("./threads.js").DecisionInbox,
 *   forYouSupported?: boolean,
 *   forYouCounts?: { unread: number, questions: number } | null,
 *   notDeliveredCount?: number,
 *   forYouElement?: HTMLElement | null,
 *   focusForYou?: boolean,
 *   activeTab?: "all" | "for_you" | "attention" | "account",
 *   onSelectTab?: (tab: "all" | "for_you" | "attention" | "account") => void,
 *   priorityOverrides?: Map<string, "P0" | "P1" | "P2">,
 *   triageOpen: boolean,
 *   suppressDock: boolean,
 *   activeIndex: number,
 *   now: number,
 *   onToggleOpen: () => void,
 *   onClear: (seat: string) => void,
 *   onOpenThread: (threadId: string) => void,
 *   onInspectSeat: (seat: string) => void,
 *   onEnterSeat?: (seat: string, btn: HTMLButtonElement) => void,
 *   onJumpOtherLine: (line: string, seat: string) => void,
 *   onOpenProposal?: (p: import("./threads.js").DecisionProposal) => void,
 *   onOpenJoin?: (j: import("./threads.js").DecisionJoin) => void,
 *   onOpenDecision?: (item: import("./threads.js").AttentionItem) => void,
 *   onCyclePriority?: (key: string, current: "P0" | "P1" | "P2") => void,
 * }} ctx
 * @returns {{ count: number, totalAllLines: number }}
 */
export function renderTriageDock(ctx) {
  const { doc, dockEl, needsPill } = ctx;
  const fySupported = ctx.forYouSupported === true;
  const raw = attentionItems(
    ctx.objects,
    ctx.threads,
    ctx.localDevice,
    ctx.priorityOverrides,
    ctx.localAccounts,
    { skipPersonMessages: fySupported, me: ctx.me ?? "" },
  );
  const items = raw.filter((it) => !ctx.archivedAlerts.has(it.key));
  const other = ctx.otherLineBlockers;
  const proposals = ctx.inbox?.proposals ?? [];
  const joins = ctx.inbox?.joins ?? [];
  const govCount = proposals.length + joins.length;
  const fyQuestions = fySupported ? Math.max(0, ctx.forYouCounts?.questions ?? 0) : 0;
  const fyUnread = fySupported ? Math.max(0, ctx.forYouCounts?.unread ?? 0) : 0;
  const ndCount = fySupported ? Math.max(0, Math.floor(ctx.notDeliveredCount ?? 0)) : 0;
  // Spec §4.13 (0055): only waiting questions count toward the decision number in the top bar.
  const totalAll = items.length + other.length + govCount + fyQuestions;
  const forYouPill = ctx.forYouPill ?? null;

  if (forYouPill !== null) {
    forYouPill.hidden = !fySupported;
    forYouPill.setAttribute("aria-expanded", String(ctx.triageOpen));
    if (fySupported) {
      const fyCount = fyQuestions > 0 ? fyQuestions : fyUnread;
      const fyLabel =
        fyCount > 0
          ? say("triage.forYouCount", { count: fyCount })
          : ndCount > 0
            ? say("triage.forYouNotDelivered", { count: ndCount })
            : say("triage.forYou");
      forYouPill.classList.toggle("has-waiting", fyQuestions > 0);
      forYouPill.classList.toggle("has-unread", fyQuestions === 0 && fyUnread > 0);
      forYouPill.classList.toggle(
        "has-not-delivered",
        fyQuestions === 0 && fyUnread === 0 && ndCount > 0,
      );
      if (ndCount > 0) {
        forYouPill.setAttribute("data-not-delivered", String(ndCount));
      } else {
        forYouPill.removeAttribute("data-not-delivered");
      }
      forYouPill.replaceChildren(
        iconEl(
          doc,
          fyQuestions > 0 ? "question" : fyCount === 0 && ndCount > 0 ? "alert" : "threads",
          { size: 12 },
        ),
        te(doc, "span", fyLabel),
      );
      forYouPill.title =
        fyQuestions > 0
          ? ndCount > 0
            ? say("triage.forYouTipWaitingNd", { count: fyQuestions, nd: ndCount })
            : say("triage.forYouTipWaiting", { count: fyQuestions })
          : fyUnread > 0
            ? ndCount > 0
              ? say("triage.forYouTipUnreadNd", { count: fyUnread, nd: ndCount })
              : say("triage.forYouTipUnread", { count: fyUnread })
            : ndCount > 0
              ? say("triage.forYouTipNotDelivered", { count: ndCount })
              : say("triage.forYouTipDefault");
    }
  }

  needsPill.hidden = forYouPill !== null ? totalAll === 0 : totalAll === 0 && !fySupported;
  needsPill.setAttribute("aria-expanded", String(ctx.triageOpen));
  if (totalAll > 0) {
    const extCount = other.length + govCount + fyQuestions;
    needsPill.replaceChildren(
      iconEl(doc, "bell", { size: 13 }),
      te(
        doc,
        "span",
        extCount > 0 && items.length > 0 ? `${items.length}+${extCount}` : String(totalAll),
      ),
    );
    const parts = [say("triage.onThisLine", { count: items.length })];
    if (fyQuestions > 0) parts.push(say("triage.waitingInForYou", { count: fyQuestions }));
    if (govCount > 0) parts.push(say("triage.proposalsJoins", { count: govCount }));
    if (other.length > 0) parts.push(say("triage.onOtherLines", { count: other.length }));
    needsPill.title = say("triage.needsPillTitle", {
      parts: parts.join(getLanguage() === "zh" ? "，" : ", "),
    });
  } else if (forYouPill === null && fySupported) {
    needsPill.replaceChildren(
      iconEl(doc, "bell", { size: 13 }),
      te(
        doc,
        "span",
        fyUnread > 0
          ? say("triage.forYouCount", { count: fyUnread })
          : ndCount > 0
            ? say("triage.forYouNotDelivered", { count: ndCount })
            : say("triage.forYou"),
      ),
    );
    needsPill.title =
      fyUnread > 0
        ? say("triage.forYouTipUnreadMsgs", { count: fyUnread })
        : ndCount > 0
          ? say("triage.forYouTipNotDelivered", { count: ndCount })
          : say("triage.forYouTipDefault");
  }

  const forYouFirst = fySupported && (fyQuestions > 0 || ctx.focusForYou === true);
  const attnCount = items.length + other.length;
  /** @type {"all" | "for_you" | "attention" | "account"} */
  let resolvedTab = ctx.activeTab ?? (ctx.focusForYou === true ? "for_you" : "all");
  if (resolvedTab === "for_you" && !fySupported) resolvedTab = "all";
  if (resolvedTab === "account" && govCount === 0) resolvedTab = "all";
  const showDock = !ctx.suppressDock && (totalAll > 0 || (fySupported && ctx.triageOpen));
  if (!showDock) {
    dockEl.classList?.toggle("is-open", false);
    if (!ctx.suppressDock && fySupported && !ctx.triageOpen && !dockEl.hidden) {
      const pillEl = [...dockEl.children].find((c) => c.classList?.contains("triage-pill"));
      if (closeTriageStackAnimated(dockEl, /** @type {HTMLElement | undefined} */ (pillEl), true)) {
        dockEl.removeAttribute("data-sig");
        return { count: items.length + govCount + fyQuestions, totalAllLines: totalAll };
      }
    }
    cancelTriageClose(dockEl);
    dockEl.hidden = true;
    if (totalAll === 0 && !fySupported) {
      dockEl.removeAttribute("data-sig");
      dockEl.replaceChildren();
    } else {
      for (const ch of [...dockEl.children]) {
        if (!ch.classList?.contains("triage-pill")) ch.remove();
      }
    }
    return { count: items.length + govCount + fyQuestions, totalAllLines: totalAll };
  }

  dockEl.hidden = false;
  dockEl.classList?.toggle("is-open", ctx.triageOpen);
  if (ctx.triageOpen) cancelTriageClose(dockEl);
  const hasBad =
    items.some((it) => it.priority === "P0" || it.kind === "failed" || it.kind === "quota") ||
    proposals.some((p) => p.kind === "hub.handover");
  const adapterSig = Array.isArray(ctx.adapters)
    ? ctx.adapters
        .map((a) =>
          a !== null && typeof a === "object"
            ? `${String(/** @type {Record<string, unknown>} */ (a)["host"] ?? "")}:${Array.isArray(/** @type {Record<string, unknown>} */ (a)["attach_command"]) ? 1 : 0}:${/** @type {Record<string, unknown>} */ (a)["transcript"] === false ? 0 : 1}`
            : "",
        )
        .join(",")
    : "";
  const sig = `${getLanguage()}|${ctx.triageOpen ? "open" : "closed"}|${ctx.activeIndex}|${items
    .map((i) => {
      const sObj = i.seat ? ctx.objects.get(i.seat) : undefined;
      const sInfo = i.seat ? seatDisplayInfo(sObj, i.seat, ctx.localDevice) : null;
      return `${i.key}:${i.priority}:${sInfo?.title ?? ""}:${sInfo?.sessionName ?? ""}:${i.detail.slice(0, 24)}`;
    })
    .join(
      ",",
    )}|${other.map((o) => `${o.line}:${o.seat}`).join(",")}|gov:${proposals.map((p) => p.proposal_id).join(",")}:${joins.map((j) => j.index).join(",")}|fy:${fySupported ? 1 : 0}:${fyQuestions}:${fyUnread}:${ndCount}:${forYouFirst ? "first" : "last"}|tab:${resolvedTab}|ad:${adapterSig}`;

  if (dockEl.getAttribute("data-sig") === sig) {
    if (ctx.triageOpen && fySupported && ctx.forYouElement && !dockEl.contains(ctx.forYouElement)) {
      const stackEl = dockEl.querySelector(".triage-stack");
      if (stackEl !== null) {
        ctx.forYouElement.classList.toggle("is-first", forYouFirst);
        const headEl = stackEl.querySelector(".tr-stack-head");
        if (forYouFirst && headEl?.nextSibling) {
          stackEl.insertBefore(ctx.forYouElement, headEl.nextSibling);
        } else {
          stackEl.append(ctx.forYouElement);
        }
      }
    }
    return { count: items.length + govCount + fyQuestions, totalAllLines: totalAll };
  }
  dockEl.setAttribute("data-sig", sig);

  const prevActive =
    /** @type {(HTMLElement & { selectionStart?: number | null, selectionEnd?: number | null, setSelectionRange?: (s: number, e: number) => void }) | null} */ (
      doc.activeElement
    );
  const hadDockFocus =
    prevActive !== null &&
    typeof dockEl.contains === "function" &&
    dockEl.contains(/** @type {Node} */ (prevActive));
  const prevSelStart =
    hadDockFocus && typeof prevActive?.selectionStart === "number"
      ? prevActive.selectionStart
      : null;
  const prevSelEnd =
    hadDockFocus && typeof prevActive?.selectionEnd === "number" ? prevActive.selectionEnd : null;

  let pill = /** @type {HTMLButtonElement | undefined} */ (
    [...dockEl.children].find((c) => c.classList?.contains("triage-pill"))
  );
  if (pill === undefined) {
    pill = doc.createElement("button");
    pill.type = "button";
    const createdPill = pill;
    createdPill.addEventListener("click", () => {
      pillToggleHandlers.get(createdPill)?.();
    });
  }
  pillToggleHandlers.set(pill, ctx.onToggleOpen);
  pill.className = `triage-pill${hasBad ? " has-bad" : ""}`;
  pill.title = ctx.triageOpen ? say("triage.collapseInbox") : say("triage.expandInbox");
  pill.setAttribute("aria-expanded", String(ctx.triageOpen));

  const cnt = doc.createElement("span");
  cnt.className = "tr-cnt";
  cnt.append(iconEl(doc, "bell", { size: 11 }), te(doc, "span", String(totalAll)));

  const chips = doc.createElement("span");
  chips.className = "tr-chips";
  const p0Count =
    items.filter((i) => i.priority === "P0").length +
    proposals.filter((p) => p.kind === "hub.handover").length;
  if (p0Count > 0) {
    chips.append(te(doc, "span", `P0·${p0Count}`, { className: "prio-tag is-p0" }));
  }
  for (const it of items.slice(0, 2)) {
    const seatName = it.seat ?? it.title.split(" · ")[0] ?? it.badge;
    chips.append(te(doc, "span", `@${seatName}`, { className: "tr-mini" }));
  }
  if (items.length > 2) {
    chips.append(te(doc, "span", `+${items.length - 2}`, { className: "tr-mini" }));
  }
  if (govCount > 0) {
    const govChip = doc.createElement("span");
    govChip.className = "tr-mini";
    govChip.title = say("triage.pendingGovTip", { count: govCount });
    govChip.append(iconEl(doc, "shield", { size: 10 }), te(doc, "span", String(govCount)));
    chips.append(govChip);
  }
  if (fyQuestions > 0) {
    const fyChip = doc.createElement("span");
    fyChip.className = "tr-mini";
    fyChip.title = say("triage.waitingInForYou", { count: fyQuestions });
    fyChip.append(iconEl(doc, "question", { size: 10 }), te(doc, "span", String(fyQuestions)));
    chips.append(fyChip);
  }
  if (other.length > 0) {
    const oChip = doc.createElement("span");
    oChip.className = "tr-mini is-other-line";
    oChip.title = say("triage.pendingOtherLinesTip", { count: other.length });
    oChip.append(
      iconEl(doc, "external-arrow", { size: 10 }),
      te(doc, "span", String(other.length)),
    );
    chips.append(oChip);
  }
  pill.replaceChildren(
    cnt,
    chips,
    iconEl(doc, ctx.triageOpen ? "chevron-up" : "chevron-down", { size: 12 }),
  );
  if (pill.parentNode !== dockEl || dockEl.children[0] !== pill) {
    dockEl.insertBefore(pill, dockEl.children[0] ?? null);
  }

  if (!ctx.triageOpen) {
    closeTriageStackAnimated(dockEl, pill, false);
    return { count: items.length + govCount + fyQuestions, totalAllLines: totalAll };
  }

  let stack = /** @type {HTMLElement | undefined} */ (
    [...dockEl.children].find((c) => c.classList?.contains("triage-stack"))
  );
  if (stack?.classList?.contains("is-closing")) {
    stack.remove();
    stack = undefined;
  }
  if (stack === undefined) {
    stack = doc.createElement("div");
    stack.className = "triage-stack";
    dockEl.append(stack);
  }

  let head = /** @type {HTMLElement | undefined} */ (
    [...stack.children].find((c) => c.classList?.contains("tr-stack-head"))
  );
  if (head === undefined) {
    head = doc.createElement("div");
    head.className = "tr-stack-head";
    stack.insertBefore(head, stack.children[0] ?? null);
  }
  const tabsWrap = doc.createElement("div");
  tabsWrap.className = "tr-tabs";
  tabsWrap.setAttribute("role", "tablist");
  /** @type {{ id: "all" | "for_you" | "attention" | "account", label: string, count: number, warn?: boolean }[]} */
  const tabDefs = [
    {
      id: "all",
      label: say("triage.tabAll"),
      count: totalAll,
      warn: hasBad || fyQuestions > 0,
    },
  ];
  if (fySupported) {
    tabDefs.push({
      id: "for_you",
      label: say("triage.forYou"),
      count: fyQuestions > 0 ? fyQuestions : fyUnread,
      warn: fyQuestions > 0,
    });
  }
  tabDefs.push({
    id: "attention",
    label: say("triage.tabAttention"),
    count: attnCount,
    warn: hasBad,
  });
  if (govCount > 0) {
    tabDefs.push({
      id: "account",
      label: say("triage.tabAccount"),
      count: govCount,
      warn: proposals.some((p) => p.kind === "hub.handover"),
    });
  }
  for (const td of tabDefs) {
    const tBtn = doc.createElement("button");
    tBtn.type = "button";
    tBtn.className = `tr-tab${resolvedTab === td.id ? " is-on" : ""}`;
    tBtn.setAttribute("role", "tab");
    tBtn.setAttribute("aria-selected", String(resolvedTab === td.id));
    tBtn.dataset["triageTab"] = td.id;
    tBtn.append(te(doc, "span", td.label));
    if (td.count > 0) {
      tBtn.append(
        te(doc, "span", String(td.count), {
          className: `tr-tab-cnt${td.warn ? " is-warn" : ""}`,
        }),
      );
    }
    tBtn.addEventListener("click", () => {
      if (ctx.onSelectTab) {
        ctx.onSelectTab(td.id);
      } else {
        dockEl.removeAttribute("data-sig");
        renderTriageDock({ ...ctx, activeTab: td.id });
      }
    });
    tabsWrap.append(tBtn);
  }
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn sm";
  closeBtn.title = say("triage.closeEsc");
  closeBtn.setAttribute("aria-label", say("triage.closeInboxAria"));
  closeBtn.append(iconEl(doc, "close", { size: 12 }));
  closeBtn.addEventListener("click", ctx.onToggleOpen);
  head.replaceChildren(tabsWrap, closeBtn);

  /** @type {HTMLElement[]} */
  const attnNodes = [];
  /** @type {HTMLElement[]} */
  const govNodes = [];

  const activeIdx =
    items.length > 0 ? ((ctx.activeIndex % items.length) + items.length) % items.length : 0;

  items.forEach((item, idx) => {
    const isBad = item.kind === "failed" || item.kind === "quota";
    const seatName = item.seat ?? item.title.split(" · ")[0] ?? "";
    const kindIcon =
      item.kind === "question" || item.kind === "person_msg"
        ? "question"
        : item.kind === "permission"
          ? "permission"
          : item.kind === "quota"
            ? "fuel"
            : "alert";

    const card = doc.createElement("div");
    card.className = `tr-card${idx === activeIdx ? " is-active" : ""}${isBad ? " is-bad" : ""}`;

    const top = doc.createElement("div");
    top.className = "tr-card-top";
    const pBtn = doc.createElement("button");
    pBtn.type = "button";
    pBtn.className = `prio-tag is-${item.priority.toLowerCase()}`;
    pBtn.textContent = item.priority;
    pBtn.title = say("triage.cyclePriority");
    pBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      ctx.onCyclePriority?.(item.key, item.priority);
    });
    const seatObj = seatName ? ctx.objects.get(seatName) : undefined;
    const seatInfo = seatName ? seatDisplayInfo(seatObj, seatName, ctx.localDevice) : null;
    const displaySeat = seatName
      ? seatInfo?.kind === "title" && seatInfo.title !== null
        ? `${quoted(clip(seatInfo.title, 20))} (@${seatName})`
        : seatInfo?.kind === "session" && seatInfo.sessionName !== null
          ? say("graph.seatSessionHeading", {
              seat: seatName,
              session: quoted(clip(seatInfo.sessionName, 16)),
            })
          : `@${seatName}`
      : item.badge;
    const fullHeading = seatName
      ? formatSeatHeading(seatObj, seatName, ctx.localDevice)
      : item.badge;
    const remoteDevice =
      seatInfo?.isRemote && typeof seatObj?.["device_name"] === "string"
        ? seatObj["device_name"]
        : null;
    const tag = doc.createElement("button");
    tag.type = "button";
    tag.className = `tr-seat-tag${isBad ? " is-bad" : ""}`;
    tag.title = visible(
      seatName
        ? remoteDevice !== null
          ? say("triage.viewSeatDetailsOnDevice", { heading: fullHeading, device: remoteDevice })
          : say("triage.viewSeatDetails", { heading: fullHeading })
        : item.badge,
    );
    tag.append(iconEl(doc, kindIcon, { size: 11 }), te(doc, "span", displaySeat));
    tag.addEventListener("click", () => {
      if (seatName && ctx.objects.has(seatName)) ctx.onInspectSeat(seatName);
      else if (item.threadId !== undefined) ctx.onOpenThread(item.threadId);
    });

    const msg = te(doc, "span", item.detail || item.title, { className: "tr-card-msg" });
    msg.title = visible(item.detail || item.title);
    top.append(pBtn, tag, msg);

    const att = /** @type {{ since?: unknown } | undefined} */ (seatObj?.["attention"]);
    const sinceTs =
      typeof att?.since === "string"
        ? att.since
        : item.threadId !== undefined
          ? (ctx.threads.get(item.threadId)?.updated ?? null)
          : null;
    if (sinceTs !== null) {
      top.append(te(doc, "span", agoText(sinceTs, ctx.now), { className: "tr-card-age" }));
    }
    card.append(top);

    const caps = hostCapabilities(seatObj, ctx.adapters);
    const optCount = item.question?.optionItems.length ?? 0;
    if (optCount > 0 && item.question !== undefined && ctx.onOpenDecision !== undefined) {
      const decRow = doc.createElement("div");
      decRow.className = "tr-cmd-row";
      const decBtn = doc.createElement("button");
      decBtn.type = "button";
      decBtn.className = "btn-gold sm";
      decBtn.title = say("triage.viewQuestionOptions", { count: optCount });
      decBtn.append(
        iconEl(doc, "layers", { size: 11 }),
        te(doc, "span", say("triage.questionCount", { count: optCount })),
      );
      decBtn.addEventListener("click", () => ctx.onOpenDecision?.(item));
      decRow.append(decBtn);
      if (caps.canAttach && ctx.onEnterSeat !== undefined && seatName) {
        const enterBtn = doc.createElement("button");
        enterBtn.type = "button";
        enterBtn.className = "btn-subtle sm";
        enterBtn.append(
          iconEl(doc, "terminal", { size: 11 }),
          te(doc, "span", say("triage.enterSeat")),
        );
        enterBtn.addEventListener("click", () => ctx.onEnterSeat?.(seatName, enterBtn));
        decRow.append(enterBtn);
      }
      if (item.threadId !== undefined) {
        const thBtn = doc.createElement("button");
        thBtn.type = "button";
        thBtn.className = "ic-btn sm";
        thBtn.title = say("triage.openFullThread");
        thBtn.append(iconEl(doc, "external-arrow", { size: 12 }));
        const tid = item.threadId;
        thBtn.addEventListener("click", () => ctx.onOpenThread(tid));
        decRow.append(thBtn);
      }
      card.append(decRow);
    } else if (item.kind === "question" || item.kind === "person_msg") {
      const row = doc.createElement("div");
      row.className = "tr-cmd-row";
      const acts = doc.createElement("div");
      acts.className = "dec-actions";
      if (caps.canAttach && ctx.onEnterSeat !== undefined && seatName) {
        const enterBtn = doc.createElement("button");
        enterBtn.type = "button";
        enterBtn.className = "btn-gold sm";
        enterBtn.append(
          iconEl(doc, "terminal", { size: 11 }),
          te(doc, "span", say("triage.enterSeat")),
        );
        enterBtn.addEventListener("click", () => ctx.onEnterSeat?.(seatName, enterBtn));
        acts.append(enterBtn);
      }
      const viewBtn = doc.createElement("button");
      viewBtn.type = "button";
      viewBtn.className = "btn-subtle sm";
      viewBtn.append(iconEl(doc, "transcript", { size: 11 }), te(doc, "span", say("triage.open")));
      viewBtn.addEventListener("click", () => {
        if (seatName) ctx.onInspectSeat(seatName);
      });
      acts.append(viewBtn);
      row.append(acts);
      card.append(row);
    } else {
      const row = doc.createElement("div");
      row.className = "tr-cmd-row";
      const acts = doc.createElement("div");
      acts.className = "dec-actions";
      if (caps.canAttach && ctx.onEnterSeat !== undefined && seatName) {
        const enterBtn = doc.createElement("button");
        enterBtn.type = "button";
        enterBtn.className = "btn-gold sm";
        enterBtn.append(
          iconEl(doc, "terminal", { size: 11 }),
          te(doc, "span", say("triage.enterSeat")),
        );
        enterBtn.addEventListener("click", () => ctx.onEnterSeat?.(seatName, enterBtn));
        acts.append(enterBtn);
      } else {
        const viewTx = doc.createElement("button");
        viewTx.type = "button";
        viewTx.className = "btn-subtle sm";
        viewTx.append(
          iconEl(doc, caps.supportsTranscript ? "transcript" : "layers", { size: 11 }),
          te(doc, "span", caps.supportsTranscript ? say("triage.open") : say("triage.details")),
        );
        viewTx.addEventListener("click", () => {
          if (seatName) ctx.onInspectSeat(seatName);
        });
        acts.append(viewTx);
      }
      if (item.kind === "failed" && seatName && !isElsewhereUnnamed(seatObj)) {
        const clearBtn = doc.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "btn-subtle sm";
        clearBtn.append(
          iconEl(doc, "refresh", { size: 11 }),
          te(doc, "span", say("triage.clearAndRetry")),
        );
        clearBtn.addEventListener("click", () => ctx.onClear(seatName));
        acts.append(clearBtn);
      }
      row.append(acts);
      card.append(row);
    }
    attnNodes.push(card);
  });

  // 0034 / #383 Decision Inbox: Global Account & LAN Governance (not scoped to a single Line)
  if (govCount > 0) {
    /** @param {string} kind */
    const govKindLabel = (kind) => {
      switch (kind) {
        case "device.approve":
        case "device.join":
          return say("triage.govApproveDevice");
        case "device.revoke":
          return say("triage.govRevokeDevice");
        case "line.rules":
          return say("triage.govLineRules");
        case "line.create":
          return say("triage.govCreateLine");
        case "line.remove":
          return say("triage.govRemoveLine");
        case "hub.handover":
          return say("triage.govHubHandover");
        case "invite.create":
          return say("triage.govSendInvite");
        case "invite.accept":
          return say("triage.govAcceptInvite");
        default:
          return say("triage.govAccountApproval");
      }
    };
    const gSec = doc.createElement("div");
    gSec.className = "tr-gov-sec";
    const gHead = doc.createElement("div");
    gHead.className = "tr-stack-head tr-gov-head";
    gHead.append(
      te(doc, "span", say("triage.govHeading", { count: govCount })),
      te(doc, "span", say("triage.govScopeGlobal"), { className: "tr-gov-scope" }),
    );
    gSec.append(gHead);
    for (const p of proposals) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "tr-gov-card";
      btn.dataset["triageProposal"] = p.proposal_id;
      btn.dataset["triageProposalKind"] = p.kind;
      const main = doc.createElement("div");
      main.className = "tr-gov-main";
      const top = doc.createElement("div");
      top.className = "tr-gov-top";
      top.append(
        iconEl(doc, "key", { size: 11 }),
        te(doc, "span", govKindLabel(p.kind)),
        ...(!p.may_confirm
          ? [te(doc, "span", say("triage.withdrawOnly"), { className: "badge-muted" })]
          : []),
      );
      main.append(
        top,
        te(doc, "span", p.title, { className: "tr-gov-title" }),
        te(
          doc,
          "span",
          (() => {
            const exp = formatExpiryShort(p.expires_at_ms);
            if (p.may_confirm) {
              return exp
                ? say("triage.reviewAndSignExpires", { time: exp })
                : say("triage.reviewAndSign");
            }
            return exp
              ? say("triage.withdrawOnlyExpires", { time: exp })
              : say("triage.withdrawOnly");
          })(),
          { className: "tr-gov-sub" },
        ),
      );
      btn.append(
        main,
        te(doc, "span", p.may_confirm ? say("triage.review") : say("triage.view"), {
          className: "btn-gold sm",
        }),
      );
      btn.addEventListener("click", () => ctx.onOpenProposal?.(p));
      gSec.append(btn);
    }
    for (const j of joins) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "tr-gov-card is-join";
      btn.dataset["triageJoin"] = String(j.index);
      const main = doc.createElement("div");
      main.className = "tr-gov-main";
      const top = doc.createElement("div");
      top.className = "tr-gov-top";
      top.append(
        iconEl(doc, "shield", { size: 11 }),
        te(doc, "span", j.rejoin ? say("triage.lanRejoin") : say("triage.lanNewDevice")),
      );
      main.append(
        top,
        te(doc, "span", quoted(j.device_name), { className: "tr-gov-title" }),
        ...(j.address ? [te(doc, "span", j.address, { className: "tr-gov-sub" })] : []),
        te(doc, "span", say("triage.onlyClaimYours"), { className: "tr-gov-sub" }),
      );
      btn.append(main, te(doc, "span", say("triage.inspect"), { className: "btn-subtle sm" }));
      btn.addEventListener("click", () => ctx.onOpenJoin?.(j));
      gSec.append(btn);
    }
    govNodes.push(gSec);
  }

  if (other.length > 0) {
    const sec = doc.createElement("div");
    sec.className = "tr-other-sec";
    sec.append(
      te(
        doc,
        "div",
        items.length > 0
          ? say("triage.otherLines", { count: other.length })
          : say("triage.acrossLines", { count: other.length }),
        { className: "tr-sec-lbl" },
      ),
    );
    for (const o of other.slice(0, 15)) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "tr-other-row";
      const left = doc.createElement("span");
      left.className = "tr-card-top";
      left.append(
        te(doc, "span", o.line, { className: "tl-line-pill" }),
        te(doc, "span", `@${o.seat} · ${clip(o.detail, 30)}`, { className: "tr-card-msg" }),
      );
      btn.append(left, iconEl(doc, "external-arrow", { size: 12 }));
      btn.addEventListener("click", () => ctx.onJumpOtherLine(o.line, o.seat));
      sec.append(btn);
    }
    attnNodes.push(sec);
  }

  const showAll = resolvedTab === "all";
  const attnPane = doc.createElement("div");
  attnPane.className = "tr-pane tr-pane-attn";
  attnPane.hidden = showAll ? attnNodes.length === 0 : resolvedTab !== "attention";
  if (attnNodes.length > 0) {
    attnPane.append(...attnNodes);
  } else {
    attnPane.append(te(doc, "p", say("triage.allClear"), { className: "tr-empty hint" }));
  }

  const govPane = doc.createElement("div");
  govPane.className = "tr-pane tr-pane-gov";
  govPane.hidden = !(showAll || resolvedTab === "account");
  if (govNodes.length > 0) {
    govPane.append(...govNodes);
  }

  // Update sibling panes around `ctx.forYouElement` in place so `forYouElement` (and any focused
  // reply textarea inside it) is never detached or reparented when counts or board items change.
  const fyEl =
    fySupported && ctx.forYouElement !== null && ctx.forYouElement !== undefined
      ? ctx.forYouElement
      : null;
  for (const ch of [...stack.children]) {
    if (ch !== head && (fyEl === null || ch !== fyEl)) {
      ch.remove();
    }
  }
  const fyVisible = fyEl !== null && (showAll || resolvedTab === "for_you");
  const placeFyFirst = fyEl !== null && (resolvedTab === "for_you" || forYouFirst);
  if (fyEl !== null) {
    fyEl.classList.toggle("is-first", placeFyFirst);
    fyEl.hidden = !fyVisible;
    if (fyEl.parentNode !== stack) {
      stack.append(fyEl);
    }
  }
  if (placeFyFirst) {
    if (govNodes.length > 0) stack.append(govPane);
    stack.append(attnPane);
  } else {
    if (govNodes.length > 0) stack.insertBefore(govPane, fyEl);
    stack.insertBefore(attnPane, fyEl);
  }

  if (
    hadDockFocus &&
    prevActive !== null &&
    doc.activeElement !== prevActive &&
    typeof dockEl.contains === "function" &&
    dockEl.contains(/** @type {Node} */ (prevActive)) &&
    typeof prevActive.focus === "function"
  ) {
    prevActive.focus({ preventScroll: true });
    if (
      prevSelStart !== null &&
      prevSelEnd !== null &&
      typeof prevActive.setSelectionRange === "function"
    ) {
      try {
        prevActive.setSelectionRange(prevSelStart, prevSelEnd);
      } catch {
        // Non-text element.
      }
    }
  }

  return { count: items.length + govCount + fyQuestions, totalAllLines: totalAll };
}
