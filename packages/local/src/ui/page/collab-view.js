// Secondary view: Threads (`#view-collab`).
// Renders thread list, message timeline, causal relations (`refs`), and participants.
// Sending from the page is disabled until person-sender support ships (0034 API).
// Pure DOM nodes only; 100% CSP safe.

import { SENDING_UNAVAILABLE_MESSAGE } from "./capabilities.js";
import { renderRelations, renderRoster, renderTasks, renderThread } from "./collab.js";
import { isSeat } from "./graph.js";
import { textElement } from "./text.js";
import { buildThreads, deviceCoverage, filterThreads, rootOf, threadOrder } from "./threads.js";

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
 *   openSeatDrawer: (seat: string) => void,
 *   closeThreadLocally: (rootId: string) => void,
 *   draw: () => void,
 * }} deps
 */
export function createCollabViewController(deps) {
  const { page, el } = deps;

  /** @param {string | null} id @param {boolean} explicit */
  function selectThread(id, explicit) {
    page.selectedThread = id;
    page.selectedExplicit = explicit;
    deps.draw();
  }

  /** @param {number} now */
  function renderCollabView(now) {
    const allObjs = [...page.status.objects.values()];
    const seatNames = allObjs
      .filter(isSeat)
      .map((o) => String(o["seat"]))
      .sort();
    const star = page.rules?.["star"];
    const hub =
      star !== null &&
      typeof star === "object" &&
      typeof (/** @type {any} */ (star).hub) === "string"
        ? /** @type {any} */ (star).hub
        : null;

    const threadsMap = buildThreads(page.messages.values(), page.status.objects, {
      closedIds: page.closedThreads,
    });
    page.threads = threadsMap;

    const allRoots = [...threadsMap.values()].filter((th) => th.parent === null).sort(threadOrder);

    // Status filter pills
    const pillsHost = el("tasks-status-pills");
    const counts = {
      all: allRoots.length,
      needs_you: allRoots.filter((r) => r.status === "needs_you").length,
      active: allRoots.filter((r) => r.status === "active").length,
      done: allRoots.filter((r) => r.status === "done").length,
    };
    const pillDefs = /** @type {const} */ ([
      { id: "all", label: "All" },
      { id: "needs_you", label: "Needs you" },
      { id: "active", label: "Active" },
      { id: "done", label: "Done" },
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

    const visibleRoots = filterThreads(allRoots, page.collabSearch, page.collabStatus, threadsMap);
    const cov = deviceCoverage(allObjs, page.localDevice);
    const covBanner = el("tasks-coverage");
    covBanner.hidden = !cov.partial;
    if (cov.partial) {
      covBanner.textContent = `Showing messages seen by this device (${cov.localDevice}) only; remote devices: ${cov.remoteDevices.join(", ")}`;
    }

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
    }

    const activeThread =
      page.selectedThread !== null ? (threadsMap.get(page.selectedThread) ?? null) : null;
    const activeRootId = activeThread !== null ? rootOf(threadsMap, activeThread.id) : null;

    renderTasks(document, el("tasks"), {
      threads: threadsMap,
      roots: visibleRoots,
      selected: page.selectedThread,
      now,
      onSelect: (id) => selectThread(id, true),
    });

    renderRoster(document, el("roster"), {
      objects: page.status.objects,
      hub,
      localDevice: page.localDevice,
      me: page.me,
      onInspect: (seat) => deps.openSeatDrawer(seat),
    });

    renderThread(document, el("thread-head"), el("thread-body"), {
      thread: activeThread,
      threads: threadsMap,
      objects: page.status.objects,
      localDevice: page.localDevice,
      archivedAlerts: deps.effectiveHiddenAlertKeys(),
      now,
      onSelect: (id) => selectThread(id, true),
      onFocusReply: () => {},
      onEnterSeat: (seat, btn) => void deps.enterSeatAction(seat, page.line ?? "", btn),
      onClear: (seat) => void deps.clearSeat(seat),
      onClose: (id) => deps.closeThreadLocally(id),
    });

    renderRelations(document, el("rel-map"), el("rel-list"), el("participants"), {
      threads: threadsMap,
      selected: activeThread,
      rootId: activeRootId,
      objects: page.status.objects,
      hub,
      now,
      onSelect: (id) => selectThread(id, true),
      onInspect: (seat) => deps.openSeatDrawer(seat),
    });

    // Composer is read-only / disabled under the shipped 0034 UI page API.
    const toSel = /** @type {HTMLSelectElement} */ (el("composer-to"));
    toSel.replaceChildren(
      ...seatNames.map((s) => {
        const opt = document.createElement("option");
        opt.value = s;
        opt.textContent = `@${s}`;
        return opt;
      }),
    );
    const toBtn = /** @type {HTMLButtonElement} */ (el("composer-to-btn"));
    toBtn.disabled = true;
    el("composer-to-label").textContent = seatNames[0] ? `@${seatNames[0]}` : "—";
    el("composer-cc-wrap").hidden = true;
    const nowChk = /** @type {HTMLInputElement} */ (el("composer-now-mode"));
    nowChk.disabled = true;
    const ta = /** @type {HTMLTextAreaElement} */ (el("composer-text"));
    ta.disabled = true;
    ta.value = "";
    ta.placeholder = SENDING_UNAVAILABLE_MESSAGE;
    const sendBtn = /** @type {HTMLButtonElement} */ (el("composer-send"));
    sendBtn.disabled = true;
    const note = el("composer-note");
    note.replaceChildren(t("span", SENDING_UNAVAILABLE_MESSAGE, { className: "hint" }));
    el("composer-guard").hidden = true;
    el("composer-risks").hidden = true;
  }

  return { selectThread, renderCollabView };
}
