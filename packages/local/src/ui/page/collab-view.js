// Board-docked Threads drawer (`#board-threads-drawer`).
// Renders thread list, message timeline, causal relations (`refs`), and clickable participant pills
// alongside the live Board canvas; sending happens from `#seat-drawer` (decision 0042).
// Pure DOM nodes only; 100% CSP safe.

import { describeReplyBlocked } from "./capabilities.js";
import { renderRelations, renderTasks, renderThread } from "./collab.js";
import { formatSeatAddressFirst, isSeat } from "./graph.js";
import { textElement, visible } from "./text.js";
import {
  buildThreads,
  filterThreads,
  recipient,
  rootOf,
  systemSubjectSeat,
  threadOrder,
} from "./threads.js";
import { t as say } from "./words-foryou.js";
import { t as saySeat } from "./words-seat.js";

export const BOARD_THREADS_WIDTH_PREF_KEY = "batolin.ui.boardThreadsWidth";
export const BOARD_THREADS_EXPANDED_PREF_KEY = "batolin.ui.boardThreadsExpanded";
export const MIN_BOARD_THREADS_WIDTH = 480;

/**
 * Clamps the docked Board Threads drawer width so both the drawer and the remaining Board stage
 * stay usable across desktop viewports.
 * @param {number} rawPx
 * @param {number} [viewportWidth]
 * @returns {number}
 */
export function clampBoardThreadsWidth(rawPx, viewportWidth = 1440) {
  const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  const maxW = vw > 900 ? Math.max(560, Math.min(1280, Math.round(vw - 220))) : 760;
  return Math.max(MIN_BOARD_THREADS_WIDTH, Math.min(maxW, Math.round(rawPx)));
}

/**
 * Parses a session-stored drawer width preference (`sessionStorage`), returning `null` when unset
 * so the responsive CSS clamp applies by default.
 * @param {string | null | undefined} raw
 * @param {number} [viewportWidth]
 * @returns {number | null}
 */
export function parseBoardThreadsWidthPref(raw, viewportWidth = 1440) {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return clampBoardThreadsWidth(n, viewportWidth);
}

/**
 * Applies custom drawer width (`--btd-width`) and full-board expanded state to `#board-threads-drawer`
 * and its header `#board-threads-expand` toggle button.
 * @param {HTMLElement | null} drawerEl
 * @param {HTMLElement | null} expandBtn
 * @param {number | null} widthPx
 * @param {boolean} expanded
 */
export function syncBoardThreadsDrawerLayout(drawerEl, expandBtn, widthPx, expanded) {
  const isExpanded = Boolean(expanded);
  if (drawerEl !== null) {
    const parentEl = drawerEl.parentElement ?? drawerEl.parentNode;
    if (parentEl !== null && parentEl !== undefined && "classList" in parentEl) {
      /** @type {HTMLElement} */ (parentEl).classList?.toggle(
        "has-threads-drawer",
        !drawerEl.hidden,
      );
    }
    drawerEl.classList.toggle("is-expanded", isExpanded);
    if (widthPx !== null && Number.isFinite(widthPx) && widthPx > 0) {
      const val = `${Math.round(widthPx)}px`;
      if (typeof drawerEl.style?.setProperty === "function") {
        drawerEl.style.setProperty("--btd-width", val);
      } else if (drawerEl.style !== undefined) {
        /** @type {any} */ (drawerEl.style)["--btd-width"] = val;
      }
    } else if (typeof drawerEl.style?.removeProperty === "function") {
      drawerEl.style.removeProperty("--btd-width");
    } else if (drawerEl.style !== undefined) {
      delete (/** @type {any} */ (drawerEl.style)["--btd-width"]);
    }
  }
  if (expandBtn !== null) {
    expandBtn.classList.toggle("is-on", isExpanded);
    expandBtn.setAttribute("aria-pressed", String(isExpanded));
    expandBtn.title = isExpanded
      ? say("collabView.titleRestoreDrawer")
      : say("collabView.titleExpandThreads");
    const span =
      typeof expandBtn.querySelector === "function" ? expandBtn.querySelector("span") : null;
    const label = isExpanded ? say("collabView.restore") : say("collabView.expand");
    if (span !== null) span.textContent = label;
    else expandBtn.textContent = label;
  }
}

/**
 * Picks the seat on this line that the chosen thread involves so the recipient box
 * (`#composer-to-label`) and `"Open @<seat> details"` always name the same seat, or `null`
 * when no thread is chosen or the thread involves no seat on the line (#753).
 * @param {import("./threads.js").Thread | null} thread
 * @param {readonly string[]} seatNames
 * @returns {string | null}
 */
export function resolveThreadTargetSeat(thread, seatNames) {
  if (thread === null || seatNames.length === 0) return null;
  const known = new Set(seatNames);
  const assigned = thread.assignees.find((s) => known.has(s));
  if (assigned !== undefined) return assigned;
  if (thread.openerKind === "seat" && known.has(thread.opener)) return thread.opener;
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const m = thread.messages[i];
    if (m === undefined) continue;
    if (m.from?.kind === "seat" && typeof m.from.name === "string" && known.has(m.from.name)) {
      return m.from.name;
    }
    const to = recipient(m.subject) ?? systemSubjectSeat(m.subject);
    if (to !== null && known.has(to.name)) return to.name;
  }
  return null;
}

/**
 * Scrolls the thread detail section into view when the user picks a thread in narrow single-column
 * layout (`<= 720px`, or whenever `.thread` stacks below `.rail`), leaving wide side-by-side
 * layouts untouched (#499, #561).
 * @param {HTMLElement | null} collabEl
 * @param {HTMLElement | null} threadEl
 * @returns {boolean}
 */
export function revealSelectedThreadOnNarrow(collabEl, threadEl) {
  if (collabEl === null || threadEl === null) return false;
  const win =
    collabEl.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
  const winW = typeof win?.innerWidth === "number" && win.innerWidth > 0 ? win.innerWidth : 0;
  let isStacked = winW > 0 && winW <= 720;
  if (
    !isStacked &&
    typeof threadEl.getBoundingClientRect === "function" &&
    typeof collabEl.getBoundingClientRect === "function"
  ) {
    const tr = threadEl.getBoundingClientRect();
    const cr = collabEl.getBoundingClientRect();
    if (cr.height > 0 && tr.top - cr.top > cr.height * 0.5) {
      isStacked = true;
    }
  }
  if (!isStacked) return false;
  if (typeof threadEl.scrollIntoView === "function") {
    threadEl.scrollIntoView({ block: "start" });
  } else if (typeof threadEl.offsetTop === "number") {
    collabEl.scrollTop = Math.max(0, threadEl.offsetTop - 8);
  }
  return true;
}

/** @param {string} tag @param {unknown} text @param {{ className?: string }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/**
 * @param {{
 *   page: any,
 *   el: (id: string) => HTMLElement,
 *   effectiveHiddenAlertKeys: () => Set<string>,
 *   enterSeatAction: (seat: string, line: string, btn?: HTMLButtonElement | null) => Promise<void>,
 *   clearSeat: (seat: string) => Promise<void>,
 *   openSeatDrawer: (seat: string, opts?: { line?: string, tab?: "overview" | "transcript" }) => void,
 *   closeThreadLocally: (rootId: string) => void,
 *   getForYouThreadState?: () => import("./threads.js").ForYouThreadState | null,
 *   draw: () => void,
 * }} deps
 */
export function createCollabViewController(deps) {
  const { page, el } = deps;

  /** @param {string} id @returns {HTMLElement | null} */
  function optEl(id) {
    try {
      return el(id);
    } catch {
      return typeof document !== "undefined" ? document.getElementById(id) : null;
    }
  }

  /** @param {string | null} id @param {boolean} explicit */
  function selectThread(id, explicit) {
    const prev = page.selectedThread;
    page.selectedThread = id;
    page.selectedExplicit = explicit;
    if (explicit && id !== null) {
      page.boardThreadsMobilePane = "detail";
      const bodyEl = optEl("thread-body");
      if (prev !== id && bodyEl !== null) {
        bodyEl.scrollTop = 0;
      }
      const drawerEl = optEl("board-threads-drawer");
      if (drawerEl !== null) {
        drawerEl.setAttribute("data-mobile-pane", "detail");
      }
    }
    if (page.boardThreadsOpen) {
      page.highlightedThread =
        id !== null && page.threads instanceof Map && page.threads.has(id)
          ? rootOf(page.threads, id)
          : id;
    }
    deps.draw();
  }

  /** @param {number} now */
  function renderCollabView(now) {
    const allObjs = [...page.status.objects.values()];
    const seatNames = allObjs
      .filter(isSeat)
      .map((o) => String(o["seat"]))
      .sort();

    const threadsMap = buildThreads(page.messages.values(), page.status.objects, {
      closedIds: page.closedThreads,
      forYou: deps.getForYouThreadState?.() ?? null,
      me: page.me,
      localDevice: page.localDevice ?? null,
    });
    page.threads = threadsMap;

    const allRoots = [...threadsMap.values()].filter((th) => th.parent === null).sort(threadOrder);

    const countEl = optEl("board-threads-count");
    if (countEl !== null) {
      countEl.textContent = String(allRoots.length);
    }

    // Status filter pills
    const pillsHost = el("tasks-status-pills");
    const counts = {
      all: allRoots.length,
      needs_you: allRoots.filter((r) => r.status === "needs_you").length,
      active: allRoots.filter((r) => r.status === "active").length,
      done: allRoots.filter((r) => r.status === "done").length,
    };
    const pillDefs = /** @type {const} */ ([
      { id: "all", label: say("collabView.filterAll") },
      { id: "needs_you", label: say("collabView.filterNeedsYou") },
      { id: "active", label: say("collabView.filterActive") },
      { id: "done", label: say("collabView.filterDone") },
    ]);
    pillsHost.replaceChildren(
      ...pillDefs.map((def) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `tasks-st-pill${page.collabStatus === def.id ? " is-on" : ""}`;
        b.textContent = `${def.label} ${counts[def.id]}`;
        b.addEventListener("click", () => {
          page.collabStatus = def.id;
          deps.draw();
        });
        return b;
      }),
    );

    const covBanner = el("tasks-coverage");
    const activeThread =
      page.selectedThread !== null ? (threadsMap.get(page.selectedThread) ?? null) : null;
    const view = {
      threads: threadsMap,
      line: page.line,
      states: page.status.objects,
      adapters: Array.isArray(page.localRawStatus?.["adapters"])
        ? page.localRawStatus["adapters"]
        : [],
      knownDeviceNames: page.knownDeviceNames,
      deliveries: new Map(),
      rejectedMessages: page.rejectedMessages,
      turnEndedMessages: page.turnEndedMessages,
      allMessages: page.messages,
      rules: page.rules,
      localDevice: page.localDevice,
      me: page.me,
      selected: activeThread?.id ?? null,
      now,
      searchQuery: page.collabSearch,
      statusFilter: page.collabStatus,
      archivedAlerts: deps.effectiveHiddenAlertKeys(),
      onSelect: (/** @type {string | null} */ id) => selectThread(id, true),
      onEnterSeat: (/** @type {string} */ seat, /** @type {HTMLButtonElement} */ btn) =>
        void deps.enterSeatAction(seat, page.line ?? "", btn),
      onClear: (/** @type {string} */ seat) => void deps.clearSeat(seat),
      onToggleClose: (/** @type {string} */ id) => deps.closeThreadLocally(id),
      onFocusReply: (/** @type {string} */ seat) => deps.openSeatDrawer(seat),
      onOpenTranscript: (/** @type {string} */ seat) =>
        deps.openSeatDrawer(seat, {
          ...(page.line ? { line: page.line } : {}),
          tab: "transcript",
        }),
    };

    const visibleRoots = filterThreads(allRoots, page.collabSearch, page.collabStatus, threadsMap);
    if (
      page.selectedThread === null ||
      !threadsMap.has(page.selectedThread) ||
      (!page.selectedExplicit && visibleRoots.length > 0)
    ) {
      if (!page.selectedExplicit && visibleRoots.length > 0) {
        page.selectedThread = visibleRoots[0]?.id ?? null;
      } else if (page.selectedThread !== null && !threadsMap.has(page.selectedThread)) {
        page.selectedThread = visibleRoots[0]?.id ?? null;
      }
      view.selected = page.selectedThread;
    }

    if (page.boardThreadsOpen) {
      page.highlightedThread =
        view.selected !== null && threadsMap.has(view.selected)
          ? rootOf(threadsMap, view.selected)
          : null;
    }
    const drawerEl = optEl("board-threads-drawer");
    if (drawerEl !== null) {
      const mobilePane =
        page.boardThreadsMobilePane === "detail" && view.selected !== null ? "detail" : "list";
      drawerEl.setAttribute("data-mobile-pane", mobilePane);
    }

    renderTasks(el("tasks"), covBanner, view);
    // Update the sibling context strip (`renderRelations`) and composer guide bar BEFORE
    // `renderThread` so `.thread-stage` / `#thread-body` already has its final flex height when
    // `syncMessageJumpRail` measures overflow synchronously (#1138).
    renderRelations({ map: el("rel-map"), list: el("rel-list"), people: el("participants") }, view);

    // Sending happens strictly from `#seat-drawer` (decision 0042).
    const selectedThread = view.selected !== null ? (threadsMap.get(view.selected) ?? null) : null;
    const targetSeat = resolveThreadTargetSeat(selectedThread, seatNames);
    const toSel = /** @type {HTMLSelectElement | null} */ (optEl("composer-to"));
    if (toSel !== null) {
      toSel.replaceChildren(
        ...seatNames.map((s) => {
          const opt = document.createElement("option");
          opt.value = s;
          opt.textContent = visible(
            formatSeatAddressFirst(page.status.objects.get(s), s, page.localDevice),
          );
          return opt;
        }),
      );
      if (targetSeat !== null) {
        toSel.value = targetSeat;
      }
    }
    const toBtn = /** @type {HTMLButtonElement | null} */ (optEl("composer-to-btn"));
    if (toBtn !== null) toBtn.disabled = true;
    const targetLabel =
      targetSeat !== null
        ? formatSeatAddressFirst(page.status.objects.get(targetSeat), targetSeat, page.localDevice)
        : null;
    const toLbl = optEl("composer-to-label");
    if (toLbl !== null) {
      toLbl.textContent = targetLabel !== null ? visible(targetLabel) : "—";
    }
    const ccWrap = optEl("composer-cc-wrap");
    if (ccWrap !== null) ccWrap.hidden = true;
    const nowChk = /** @type {HTMLInputElement | null} */ (optEl("composer-now-mode"));
    if (nowChk !== null) nowChk.disabled = true;
    const writeFromDetailsMsg = saySeat("cap.writeFromDetails");
    const ta = /** @type {HTMLTextAreaElement | null} */ (optEl("composer-text"));
    if (ta !== null) {
      ta.disabled = true;
      ta.value = "";
      ta.placeholder = writeFromDetailsMsg;
    }
    const sendBtn = /** @type {HTMLButtonElement | null} */ (optEl("composer-send"));
    if (sendBtn !== null) {
      sendBtn.disabled = true;
      sendBtn.hidden = true;
    }
    const note = el("composer-note");
    if (targetSeat !== null && targetLabel !== null) {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn-gold sm btd-open-seat-btn";
      openBtn.setAttribute("data-open-seat-details", targetSeat);
      openBtn.textContent = visible(say("collabView.openSeatDetails", { seat: targetLabel }));
      openBtn.addEventListener("click", () => deps.openSeatDrawer(targetSeat));
      note.replaceChildren(t("span", `${writeFromDetailsMsg} `, { className: "hint" }), openBtn);
    } else {
      note.replaceChildren(t("span", writeFromDetailsMsg, { className: "hint" }));
    }
    const guardEl = el("composer-guard");
    const targetObj = targetSeat !== null ? page.status.objects.get(targetSeat) : undefined;
    const rbCause =
      targetSeat !== null && page.replyBlockedCauses instanceof Map
        ? (page.replyBlockedCauses.get(`${page.line ?? ""}\0${targetSeat}`) ?? null)
        : null;
    const targetRb = describeReplyBlocked(targetObj?.["reply_blocked"], { cause: rbCause });
    if (targetRb !== null) {
      guardEl.hidden = false;
      guardEl.textContent = targetRb.fullText;
    } else {
      guardEl.hidden = true;
      guardEl.textContent = "";
    }
    const risksEl = optEl("composer-risks");
    if (risksEl !== null) risksEl.hidden = true;

    renderThread(
      {
        head: el("thread-head"),
        body: el("thread-body"),
        rail: optEl("thread-jump-rail"),
      },
      view,
    );
  }

  return { selectThread, renderCollabView };
}
