// Slide-over seat detail drawer (spec §4.13 "席位详情", §4.13 "进入", 0036 read-only transcript):
//   - Calls `seat.enter` with `{ line, seat }` only; never synthesizes attach CLI commands.
//   - When `seat.enter` returns `{ opened: false, command }`, copies and surfaces `command.shell`.
//   - Supports `seat.start`, `seat.stop`, `seat.clear` with `{ seat }` only.
//   - Follows `seat.transcript.follow` for local seats and displays `queue.list` + state object fields.
//   - Composer is clearly disabled until person-sender support ships.
// Pure DOM nodes only; 100% CSP safe.

import { parseSeatEnterResult, SENDING_UNAVAILABLE_MESSAGE } from "./capabilities.js";
import {
  context,
  contextHealth,
  formatTranscriptTime,
  groupTranscriptTurns,
  hostCapabilities,
  normalizeTranscript,
  resumeTranscript,
  seatBackground,
  seatQuestion,
  seatTitle,
  stateClass,
} from "./graph.js";
import { hostIconName, iconEl } from "./icons.js";
import { queueRows, seatRow } from "./model.js";
import {
  hideOverlaySurface,
  morphButtonInPlace,
  showOverlaySurface,
  triggerShake,
  updateSegmentedSlider,
} from "./motion.js";
import { postNativeOverlay } from "./overlay.js";
import { renderPlainText, textElement, visible } from "./text.js";
import { parseLinks, parseSafeLinkUrl } from "./threads.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

const LINK_CONFIRM_ARM_MS = 400;

/** The entries of a conversation kept on the page; as many as one stream gives first (4.14). */
const TX_KEPT = 200;
/** The first and the longest wait before a conversation is followed again (ms). */
const TX_RETRY_MIN_MS = 1_000;
const TX_RETRY_MAX_MS = 30_000;
/** Why a conversation is not live, in the drawer's words. */
const TX_BROKEN = {
  connection: "the connection to batolin was lost. Connecting again…",
  reading: "the conversation cannot be read right now. Trying again…",
  // Not a fault: said as it is, without a since.
  noSession:
    "This seat has no session now. This is its last one; a new one appears here by itself.",
  gone: "This is the last of its conversation.",
};
/** What is said without a since and not as a fault. */
const TX_PLAIN = new Set([TX_BROKEN.noSession, TX_BROKEN.gone]);

/** A time of this computer's day, HH:MM. @param {number} ms */
function hourMinute(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * @param {{
 *   page: any,
 *   el: (id: string) => HTMLElement,
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   sendWs: (frame: Record<string, unknown>) => boolean,
 *   captureFocusTarget: () => HTMLElement | null,
 *   restoreFocusTarget: (node: HTMLElement | null) => void,
 *   closeMenus: () => void,
 *   copyText: (text: string, btn?: HTMLElement | null) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   recordHistory: (entry: { kind: "gov" | "seat" | "snooze", line: string, seat: string, summary: string }) => void,
 *   openRemoveSeatSheet?: (seat: string, line: string) => void,
 *   draw: () => void,
 *   linkConfirmArmMs?: number,
 * }} deps
 */
export function createSeatDrawerController(deps) {
  const { page, el } = deps;
  /** @type {HTMLElement | null} */
  let lastFocusBeforeDrawer = null;
  let lastTxSig = "";
  /** @type {string | null} */
  let lastTxSeat = null;
  /** @type {import("./graph.js").TranscriptItem | null} */
  let lastFirstEntry = null;
  /** @type {import("./graph.js").TranscriptItem | null} */
  let lastTailEntry = null;
  /** @type {Set<import("./graph.js").TranscriptItem>} */
  const expandedStepEntries = new Set();
  /** @type {Set<string>} */
  const expandedFallbackKeys = new Set();
  /** @type {Set<import("./graph.js").TranscriptItem>} */
  const collapsedLiveEntries = new Set();
  /** @type {Map<HTMLDetailsElement, import("./graph.js").TranscriptItem[]>} */
  let renderedFoldSteps = new Map();
  let lastRenderWasLive = false;
  let transcriptReplaySynced = false;
  let txRenderGen = 0;
  /** Why the conversation shown is not live now (null: it is, or none is followed). */
  /** @type {string | null} */
  let txBroken = null;
  /** Since when (ms); kept while it is not, whatever the reason has become. */
  let txBrokenAt = 0;
  /** Since when the page has no connection (null: it has one). */
  /** @type {number | null} */
  let lostAt = null;
  /**
   * What the drawer has of its seat: nothing yet, its state object, or none any more (it was
   * removed, or has another name).
   * @type {"unknown" | "known" | "gone"}
   */
  let subject = "unknown";
  /** The session the seat had last, to tell whether it is the same one that comes back. */
  /** @type {string | null} */
  let lastSession = null;
  /** Said above the conversation once the name is there again (empty: nothing to say). */
  let backNote = "";
  /** The entries read anew after a break, until all are there (null: not reading anew). */
  /** @type {import("./graph.js").TranscriptItem[] | null} */
  let txAgain = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let txRetry = null;
  let txRetryMs = TX_RETRY_MIN_MS;
  /** When it was last live from its start on (ms). */
  let txLiveAt = 0;
  /** @type {HTMLElement | null} */
  let lastFocusBeforeLinkConfirm = null;
  let linkConfirmOpen = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let linkConfirmArmTimer = null;
  /** @type {((ev: KeyboardEvent) => void) | null} */
  let linkConfirmKeyHandler = null;

  /**
   * Opens the in-page external link confirmation dialog (spec §4.13 "链接", decision 0048).
   * Never fetches or previews the link and never navigates until the user clicks "Open in new tab"
   * after the double-click arming delay (`LINK_CONFIRM_ARM_MS`).
   * @param {{ url: string, host: string, label: string }} lk
   * @param {{ seat: string, line: string, title: string | null }} src
   */
  function openLinkConfirm(lk, src) {
    const safe = parseSafeLinkUrl(lk.url);
    if (safe === null) return;
    const sheet = document.getElementById("link-confirm-sheet");
    const backdrop = document.getElementById("link-confirm-backdrop");
    if (sheet === null || backdrop === null) return;

    if (linkConfirmArmTimer !== null) {
      clearTimeout(linkConfirmArmTimer);
      linkConfirmArmTimer = null;
    }
    if (linkConfirmKeyHandler !== null && typeof sheet.removeEventListener === "function") {
      sheet.removeEventListener("keydown", linkConfirmKeyHandler);
      linkConfirmKeyHandler = null;
    }

    lastFocusBeforeLinkConfirm = deps.captureFocusTarget();
    linkConfirmOpen = true;

    const head = document.createElement("div");
    head.className = "prop-head";
    const headInfo = document.createElement("div");
    headInfo.append(
      t("p", "EXTERNAL LINK", { className: "eyebrow" }),
      t("h2", "Open external link?", { className: "prop-title" }),
    );
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ic-btn";
    closeBtn.title = "Close (Esc)";
    closeBtn.setAttribute("aria-label", "Close external link confirmation");
    closeBtn.append(iconEl(document, "close", { size: 14 }));
    closeBtn.addEventListener("click", () => closeLinkConfirm());
    head.append(headInfo, closeBtn);

    // Put authoritative seat + line first and alone; mark any session-chosen title separately below.
    const meta = document.createElement("dl");
    meta.className = "link-confirm-meta";
    const seatIdentity = src.line ? `@${src.seat} · ${src.line}` : `@${src.seat}`;
    meta.append(t("dt", "From seat"), t("dd", seatIdentity, { className: "mono" }));
    if (src.title !== null && src.title !== "") {
      meta.append(
        t("dt", "Session title"),
        t("dd", src.title, { className: "link-confirm-session-title" }),
      );
    }
    meta.append(t("dt", "Host"), t("dd", safe.host, { className: "mono" }));

    const urlBox = document.createElement("div");
    urlBox.className = "link-confirm-url-box";
    urlBox.append(
      t("span", "Full address", { className: "link-confirm-url-lbl" }),
      t("div", safe.url, { className: "link-confirm-url mono" }),
    );

    const note = t(
      "p",
      "A session wrote this address. Opening it uses your signed-in browser, and the address itself can carry what the session has read. Verify the host and full address before continuing.",
      { className: "link-confirm-note" },
    );

    const foot = document.createElement("div");
    foot.className = "prop-foot";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.setAttribute("data-link-cancel", "1");
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => closeLinkConfirm());

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn-subtle sm";
    copyBtn.setAttribute("data-link-copy", "1");
    copyBtn.append(iconEl(document, "copy", { size: 11 }), t("span", "Copy"));
    copyBtn.addEventListener("click", () => {
      deps.copyText(safe.url, copyBtn);
      deps.showReceipt("Copied link address");
    });

    const armMs =
      typeof deps.linkConfirmArmMs === "number" && deps.linkConfirmArmMs >= 0
        ? deps.linkConfirmArmMs
        : LINK_CONFIRM_ARM_MS;
    let openArmed = armMs === 0;

    const openLink = document.createElement("a");
    openLink.className = `btn-gold sm link-confirm-open${openArmed ? "" : " is-arming"}`;
    openLink.setAttribute("data-link-open", "1");
    openLink.href = safe.url;
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer";
    if (!openArmed) {
      openLink.setAttribute("aria-disabled", "true");
      linkConfirmArmTimer = setTimeout(() => {
        linkConfirmArmTimer = null;
        openArmed = true;
        openLink.removeAttribute("aria-disabled");
        openLink.classList.remove("is-arming");
      }, armMs);
    }
    openLink.append(iconEl(document, "external-arrow", { size: 11 }), t("span", "Open in new tab"));
    openLink.addEventListener("click", (ev) => {
      if (!openArmed) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      closeLinkConfirm();
    });

    foot.append(cancelBtn, copyBtn, openLink);
    sheet.tabIndex = -1;
    sheet.replaceChildren(head, meta, urlBox, note, foot);

    // Keep Tab / Shift+Tab focus trapped inside the modal dialog (`aria-modal="true"`).
    const focusables = /** @type {HTMLElement[]} */ ([closeBtn, cancelBtn, copyBtn, openLink]);
    linkConfirmKeyHandler = (ev) => {
      if (!linkConfirmOpen || ev.key !== "Tab") return;
      ev.preventDefault();
      const active = /** @type {HTMLElement | null} */ (document.activeElement);
      const idx = active !== null ? focusables.indexOf(active) : -1;
      const target = ev.shiftKey
        ? focusables[idx <= 0 ? focusables.length - 1 : idx - 1]
        : focusables[idx < 0 || idx >= focusables.length - 1 ? 0 : idx + 1];
      target?.focus();
    };
    sheet.addEventListener("keydown", linkConfirmKeyHandler);

    showOverlaySurface(sheet, backdrop);
    if (typeof cancelBtn.focus === "function") {
      requestAnimationFrame(() => cancelBtn.focus());
    }
  }

  /** @param {boolean} [restoreFocus] */
  function closeLinkConfirm(restoreFocus = true) {
    if (linkConfirmArmTimer !== null) {
      clearTimeout(linkConfirmArmTimer);
      linkConfirmArmTimer = null;
    }
    const sheet = document.getElementById("link-confirm-sheet");
    const backdrop = document.getElementById("link-confirm-backdrop");
    if (
      sheet !== null &&
      linkConfirmKeyHandler !== null &&
      typeof sheet.removeEventListener === "function"
    ) {
      sheet.removeEventListener("keydown", linkConfirmKeyHandler);
    }
    linkConfirmKeyHandler = null;
    const wasOpen = linkConfirmOpen;
    linkConfirmOpen = false;
    if (sheet !== null) {
      hideOverlaySurface(sheet, backdrop, { immediate: true });
      sheet.replaceChildren();
    } else if (backdrop !== null) {
      backdrop.hidden = true;
    }
    const prev = lastFocusBeforeLinkConfirm;
    lastFocusBeforeLinkConfirm = null;
    if (wasOpen && restoreFocus) {
      deps.restoreFocusTarget(prev);
    }
  }

  function isLinkConfirmOpen() {
    return linkConfirmOpen;
  }

  function stopSeatTranscript() {
    if (page.transcriptId !== null) {
      deps.sendWs({ unfollow: page.transcriptId });
      page.transcriptId = null;
    }
    page.transcriptSeat = null;
    page.transcriptEntries = [];
    page.transcriptError = null;
    lastTxSig = "";
    lastTxSeat = null;
    lastFirstEntry = null;
    lastTailEntry = null;
    expandedStepEntries.clear();
    expandedFallbackKeys.clear();
    collapsedLiveEntries.clear();
    renderedFoldSteps.clear();
    lastRenderWasLive = false;
    transcriptReplaySynced = false;
    txRenderGen += 1;
    txAgain = null;
    txRetryMs = TX_RETRY_MIN_MS;
    if (txRetry !== null) clearTimeout(txRetry);
    txRetry = null;
    sayTranscriptBroken(null);
  }

  /** Says above the conversation that it is not live, and why (null: it is again). */
  /** @param {string | null} why */
  function sayTranscriptBroken(why) {
    if (why !== null && txBroken === null) txBrokenAt = Date.now();
    txBroken = why;
    const box = document.getElementById("drawer-tx-broken");
    if (box === null) return;
    const text =
      why === null || TX_PLAIN.has(why)
        ? (why ?? backNote)
        : `Not live since ${hourMinute(txBrokenAt)}: ${why}`;
    box.className = why === null || TX_PLAIN.has(why) ? "tx-notice" : "tx-notice is-warn";
    if (box.textContent !== text) box.textContent = text;
    box.hidden = text === "";
  }

  /**
   * The stream of the conversation shown broke off: said, what is shown stays, and it is followed
   * again: once the page is (connected), or after a while when it is.
   * @param {string} why
   */
  function transcriptBroke(why) {
    page.transcriptId = null;
    txAgain = null;
    sayTranscriptBroken(why);
    if (txRetry !== null) clearTimeout(txRetry);
    txRetry = null;
    if (!page.connected) return;
    // The wait is short again only once it held for a while: one that breaks off as soon as it is
    // there would be read whole every second.
    if (txLiveAt !== 0 && Date.now() - txLiveAt >= TX_RETRY_MAX_MS) txRetryMs = TX_RETRY_MIN_MS;
    txLiveAt = 0;
    txRetry = setTimeout(() => {
      txRetry = null;
      resumeSeatTranscript();
    }, txRetryMs);
    txRetryMs = Math.min(txRetryMs * 2, TX_RETRY_MAX_MS);
  }

  /** The seat's state and figures are as old as the lost connection: greyed, and said. */
  function sayStale() {
    const pane = document.getElementById("drawer-overview-pane");
    const state = document.getElementById("drawer-seat-state");
    if (pane === null || state === null) return;
    const text = lostAt === null ? "" : `As of ${hourMinute(lostAt)}: not live`;
    for (const node of [pane, state]) {
      if (lostAt === null) node.removeAttribute("data-stale");
      else node.setAttribute("data-stale", text);
    }
  }

  /** The page lost its connection: its streams are gone with it. */
  function disconnected() {
    lostAt ??= Date.now();
    sayStale();
    page.transcriptId = null;
    // A gone seat's conversation is over: it is not connected again, and does not say it will be.
    if (page.queueSeat === null || page.transcriptError !== null || subject === "gone") return;
    transcriptBroke(TX_BROKEN.connection);
  }

  /** The page is connected again: the drawer's figures come anew, its conversation goes on. */
  function connected() {
    lostAt = null;
    sayStale();
    resumeSeatTranscript();
  }

  /** Follows the open drawer's conversation again, going on from what is shown. */
  function resumeSeatTranscript() {
    const seat = page.queueSeat;
    const line = drawerLine();
    if (!page.connected || page.transcriptId !== null || seat === null || subject === "gone") {
      return;
    }
    if (txBroken === null) {
      // Never followed (opened while there was no connection), or refused then: from the start.
      followSeatTranscript(seat, line);
      return;
    }
    if (line === null || line === "") return;
    if (txRetry !== null) clearTimeout(txRetry);
    txRetry = null;
    txAgain = [];
    page.transcriptSeat = seat;
    page.transcriptId = page.nextId++;
    deps.sendWs({
      follow: "seat.transcript.follow",
      id: page.transcriptId,
      params: { seat, tail: TX_KEPT },
      line,
    });
  }

  /** The seat is gone: its conversation stays as it is, and is not asked for any more. */
  function transcriptOver() {
    if (page.transcriptId !== null) deps.sendWs({ unfollow: page.transcriptId });
    page.transcriptId = null;
    txAgain = null;
    if (txRetry !== null) clearTimeout(txRetry);
    txRetry = null;
    sayTranscriptBroken(page.transcriptEntries.length > 0 ? TX_BROKEN.gone : null);
    // Drawn again: its last turn is not being worked on any more.
    renderSeatTranscript();
  }

  /** The followed conversation's stream ended (server.ts `ended`). */
  /** @param {{ error?: unknown, reason?: unknown }} m */
  function transcriptEnded(m) {
    page.transcriptId = null;
    const error =
      m.error !== null && typeof m.error === "object"
        ? /** @type {{ code: string, message?: string }} */ (m.error)
        : null;
    if (error !== null && (txBroken === null || error.code === "not_local")) {
      // Refused when first asked for: there is nothing to go on from.
      stopSeatTranscript();
      page.transcriptError = error;
      renderSeatTranscript();
      return;
    }
    const code = error?.code ?? String(m.reason ?? "");
    transcriptBroke(
      code === "no_instance"
        ? TX_BROKEN.noSession
        : page.connected && code !== "disconnected"
          ? TX_BROKEN.reading
          : TX_BROKEN.connection,
    );
  }

  /** An event of the followed conversation (4.14 `entry`, `synced`, `lost`). */
  /** @param {Record<string, unknown>} ev */
  function transcriptEvent(ev) {
    if (ev["event"] === "entry" && ev["entry"] && typeof ev["entry"] === "object") {
      const parsed = normalizeTranscript([ev["entry"]]);
      if (parsed.length === 0) return;
      const into = txAgain ?? page.transcriptEntries;
      into.push(...parsed);
      if (into.length > TX_KEPT) into.splice(0, into.length - TX_KEPT);
      if (txAgain === null) renderSeatTranscript();
    } else if (ev["event"] === "synced") {
      const again = txAgain;
      if (again !== null) {
        txAgain = null;
        page.transcriptEntries = resumeTranscript(page.transcriptEntries, again);
      }
      txLiveAt = Date.now();
      sayTranscriptBroken(null);
      renderSeatTranscript({ forceScrollBottom: again === null, replaySynced: true });
    } else if (ev["event"] === "lost" && page.transcriptId !== null) {
      // Entries were dropped on the way: read again.
      deps.sendWs({ unfollow: page.transcriptId });
      transcriptBroke(TX_BROKEN.reading);
    }
  }

  /** Resolves the line currently held by the drawer (defaults to the active canvas line). */
  function drawerLine() {
    return page.queueLine ?? page.line ?? null;
  }

  /** Resolves the state object for `{ line, seat }` across all known line snapshots (#7).
   * @param {string | null} line
   * @param {string} seat
   */
  function drawerObject(line, seat) {
    if (line !== null && line !== page.line) {
      return page.allLines?.get(line)?.objects?.get(seat);
    }
    return page.status.objects.get(seat);
  }

  /** @param {string} seat @param {string | null} [line] */
  function followSeatTranscript(seat, line = drawerLine()) {
    stopSeatTranscript();
    if (!page.connected || line === null || line === "") return;
    page.transcriptSeat = seat;
    page.transcriptEntries = [];
    page.transcriptError = null;
    page.transcriptId = page.nextId++;
    deps.sendWs({
      follow: "seat.transcript.follow",
      id: page.transcriptId,
      params: { seat, tail: 80 },
      line,
    });
  }

  /** @param {"overview" | "transcript"} tab */
  function setDrawerTab(tab) {
    page.drawerTab = tab;
    const wide = window.matchMedia("(min-width: 720px)").matches;
    el("drawer-tab-overview").classList.toggle("is-on", tab === "overview");
    el("drawer-tab-overview").setAttribute("aria-selected", String(tab === "overview"));
    el("drawer-tab-transcript").classList.toggle("is-on", tab === "transcript");
    el("drawer-tab-transcript").setAttribute("aria-selected", String(tab === "transcript"));
    el("drawer-overview-pane").hidden = !wide && tab !== "overview";
    el("drawer-transcript-pane").hidden = !wide && tab !== "transcript";
    requestAnimationFrame(() =>
      updateSegmentedSlider("drawer-tab-slider", `#drawer-tab-${tab}`, ""),
    );
    if (wide || tab === "transcript") renderSeatTranscript({ forceScrollBottom: true });
  }

  /**
   * Calls `seat.enter` with `{ line, seat }` only.
   * Never synthesizes attach CLI commands or runs shell commands from the page.
   * @param {string} seat
   * @param {string} line
   * @param {HTMLButtonElement | null} [btn]
   */
  async function enterSeatAction(seat, line, btn = null) {
    const targetLine = line || page.line || "";
    if (!targetLine || !seat) return;
    const r = await deps.ask("seat.enter", { line: targetLine, seat }, targetLine);
    if (!r.ok) {
      const detail =
        r.error.code === "no_attach"
          ? `${seat} has no attach method (no_attach)`
          : `Enter failed (${r.error.code}${r.error.message ? `: ${r.error.message}` : ""})`;
      deps.showReceipt(detail, true);
      if (btn !== null) triggerShake(btn);
      return;
    }
    const parsed = parseSeatEnterResult(r.result);
    if (parsed === null) {
      deps.showReceipt("Unrecognized seat.enter response", true);
      return;
    }
    if (parsed.opened) {
      if (btn !== null) {
        morphButtonInPlace(btn, [iconEl(document, "check", { size: 11 }), t("span", "Opened")]);
      }
      deps.showReceipt(`Opened @${seat} in terminal`);
      return;
    }
    const shell = parsed.command.shell;
    if (shell !== "") {
      postNativeOverlay({ type: "copy", text: shell });
      if (btn !== null) {
        deps.copyText(shell, btn);
      } else {
        try {
          await navigator.clipboard.writeText(shell);
        } catch {
          // Clipboard may be unavailable in non-secure/background contexts.
        }
      }
      const whereHint =
        parsed.where === "remote" && parsed.command.device_name
          ? `Run on ${parsed.command.device_name}:`
          : "Copied attach command:";
      deps.showReceipt(`${whereHint}${shell}`);
      return;
    }
    deps.showReceipt(`${seat} did not return a command to copy`, true);
  }

  /**
   * Calls `seat.start`, `seat.stop`, or `seat.clear` with `{ seat }` only.
   * @param {"seat.start" | "seat.stop" | "seat.clear"} op
   * @param {string} seat
   * @param {string} [line]
   * @param {HTMLButtonElement | null} [btn]
   */
  async function lifecycleSeatAction(op, seat, line = "", btn = null) {
    const targetLine = line || page.line;
    if (targetLine === null || targetLine === "") return;
    if (btn !== null) btn.disabled = true;
    try {
      const r = await deps.ask(op, { seat }, targetLine);
      if (!r.ok) {
        const msg = r.error.message ? `: ${r.error.message}` : "";
        deps.showReceipt(`${op} failed (${r.error.code}${msg})`, true);
        if (btn !== null) triggerShake(btn);
        return;
      }
      const label =
        op === "seat.start" ? "Started" : op === "seat.stop" ? "Stopped" : "Cleared failure";
      deps.recordHistory({ kind: "seat", line: targetLine, seat, summary: `${label} (${op})` });
      deps.showReceipt(`@${seat} ${label}`);
      if (btn !== null) {
        morphButtonInPlace(btn, [iconEl(document, "check", { size: 11 }), t("span", label)], {
          morphClass: "is-morphed-gold",
        });
      }
      deps.draw();
    } finally {
      if (btn !== null) btn.disabled = false;
    }
  }

  /** @param {string} seat @param {{ line?: string, tab?: "overview" | "transcript" }} [opts] */
  function openSeatDrawer(seat, opts = {}) {
    closeLinkConfirm(false);
    lastFocusBeforeDrawer = deps.captureFocusTarget();
    deps.closeMenus();
    if (page.triageOpen) {
      page.triageOpen = false;
      el("triage-dock").removeAttribute("data-sig");
    }
    const targetLine = opts.line && opts.line !== "" ? opts.line : page.line;
    page.queueLine = targetLine;
    page.queueSeat = seat;
    page.drawerTab = opts.tab ?? "overview";
    subject = "unknown";
    backNote = "";
    showOverlaySurface(el("seat-drawer"), el("drawer-backdrop"));
    renderSeatDrawer();
    void loadQueue();
    followSeatTranscript(seat, targetLine);
    setDrawerTab(page.drawerTab);
    deps.draw();
  }

  function closeDrawer() {
    closeLinkConfirm(false);
    backNote = "";
    stopSeatTranscript();
    page.queueSeat = null;
    page.queueLine = null;
    hideOverlaySurface(el("seat-drawer"), el("drawer-backdrop"));
    const prev = lastFocusBeforeDrawer;
    lastFocusBeforeDrawer = null;
    deps.restoreFocusTarget(prev);
    deps.draw();
  }

  async function loadQueue() {
    const seat = page.queueSeat;
    const line = drawerLine();
    const list = el("drawer-queue");
    const cnt = el("drawer-queue-cnt");
    if (seat === null || line === null || line === "") {
      list.replaceChildren();
      cnt.textContent = "0";
      return;
    }
    const key = `${line}/${seat}`;
    const ticket = page.queueTickets.begin(key);
    const r = await deps.ask("queue.list", { seat }, line);
    if (!page.queueTickets.current(ticket, `${drawerLine() ?? ""}/${page.queueSeat ?? ""}`)) return;
    if (!r.ok) {
      list.replaceChildren(
        t("li", `${r.error.code}${r.error.message ? `: ${r.error.message}` : ""}`, {
          className: "error",
        }),
      );
      return;
    }
    const rows = queueRows(/** @type {never} */ (r.result));
    cnt.textContent = String(rows.length);
    if (rows.length === 0) {
      list.replaceChildren(t("li", "Queue is empty", { className: "hint" }));
      return;
    }
    list.replaceChildren(
      ...rows.map((row) => {
        const li = document.createElement("li");
        li.className = "q-row";
        li.append(t("span", row.text, { className: "mono" }));
        return li;
      }),
    );
  }

  /** @param {{ messageCount: number, toolCount: number, active: boolean }} seg */
  function formatFoldLabel(seg) {
    /** @type {string[]} */
    const parts = [];
    if (seg.messageCount > 0) {
      parts.push(seg.messageCount === 1 ? "1 message" : `${seg.messageCount} messages`);
    }
    if (seg.toolCount > 0) {
      parts.push(seg.toolCount === 1 ? "1 tool call" : `${seg.toolCount} tool calls`);
    }
    const detail = parts.join(" · ");
    if (seg.active) return detail ? `Working · ${detail}` : "Working";
    return detail || "Steps";
  }

  /** @param {{ forceScrollBottom?: boolean, replaySynced?: boolean }} [renderOpts] */
  function renderSeatTranscript(renderOpts = {}) {
    const seat = page.queueSeat;
    const list = el("drawer-tx-list");
    const notice = el("drawer-tx-notice");
    const badge = el("drawer-tx-badge");
    const scopeEl = el("drawer-tx-scope");
    if (seat === null) return;

    const line = drawerLine();
    const o = drawerObject(line, seat);
    const isRemote =
      typeof o?.["device_name"] === "string" &&
      o["device_name"] !== "" &&
      o["device_name"] !== page.localDevice;
    const isForeign = typeof o?.["user"] === "string" && o["user"] !== "" && o["user"] !== page.me;
    const sig = /** @type {Record<string, unknown> | undefined} */ (o?.["signals"]);
    const usingLiveEntries = page.transcriptEntries.length > 0;
    const rawEntries = usingLiveEntries
      ? page.transcriptEntries
      : normalizeTranscript(sig?.["transcript"]);

    badge.hidden = rawEntries.length === 0;
    badge.textContent = String(rawEntries.length);

    const caps = hostCapabilities(o);
    const of = caps.host === "" ? "" : `${caps.host} · `;
    scopeEl.textContent =
      rawEntries.length > 0 ? `${of}read-only (${rawEntries.length})` : `${of}read-only`;

    if (isForeign) {
      const nextSig = `foreign|${line ?? ""}|${seat}`;
      if (nextSig === lastTxSig) return;
      lastTxSig = nextSig;
      lastTxSeat = seat;
      renderedFoldSteps.clear();
      collapsedLiveEntries.clear();
      lastRenderWasLive = false;
      transcriptReplaySynced = false;
      txRenderGen += 1;
      notice.hidden = false;
      notice.className = "tx-notice is-warn";
      notice.replaceChildren(
        iconEl(document, "lock", { size: 12 }),
        t("span", "Cross-user boundary (§6.2): transcripts of other users are not read."),
      );
      list.replaceChildren();
      return;
    }

    if (page.transcriptError !== null || (isRemote && rawEntries.length === 0)) {
      const errCode = page.transcriptError?.code ?? "not_local";
      const errMsg = page.transcriptError?.message ?? "";
      const dev = typeof o?.["device_name"] === "string" ? o["device_name"] : "remote device";
      const nextSig = `err|${line ?? ""}|${seat}|${errCode}|${errMsg}|${dev}`;
      if (nextSig === lastTxSig) return;
      lastTxSig = nextSig;
      lastTxSeat = seat;
      renderedFoldSteps.clear();
      collapsedLiveEntries.clear();
      lastRenderWasLive = false;
      transcriptReplaySynced = false;
      txRenderGen += 1;
      notice.hidden = false;
      notice.className = "tx-notice";
      const msg =
        errCode === "not_local"
          ? `Runs on ${dev} (not_local): transcripts are readable locally only. Click Enter to copy the attach command.`
          : `Unable to read transcript (${errCode}${errMsg ? `: ${errMsg}` : ""}).`;
      const enterBtn = document.createElement("button");
      enterBtn.type = "button";
      enterBtn.className = "btn-subtle sm";
      enterBtn.append(iconEl(document, "terminal", { size: 11 }), t("span", "Get attach command"));
      enterBtn.addEventListener("click", () => {
        void enterSeatAction(seat, line ?? "", enterBtn);
      });
      notice.replaceChildren(iconEl(document, "server", { size: 12 }), t("span", msg), enterBtn);
      list.replaceChildren();
      return;
    }

    const filter = page.transcriptFilter;
    const isWorking = stateClass(o?.["state"]) === "working";
    const waitingFor = typeof o?.["waiting_for"] === "string" ? o["waiting_for"].trim() : "";
    const firstEntry = rawEntries[0] ?? null;
    const lastEntry = rawEntries[rawEntries.length - 1] ?? null;
    const nextSig = `${line ?? ""}|${seat}|${filter}|${isWorking ? 1 : 0}|${waitingFor}|${rawEntries.length}|${lastEntry?.at ?? ""}|${lastEntry?.kind ?? ""}|${lastEntry?.tool ?? ""}|${lastEntry?.text.length ?? 0}`;
    const sameEndpoints = firstEntry === lastFirstEntry && lastEntry === lastTailEntry;
    if (renderOpts.replaySynced === true) {
      transcriptReplaySynced = true;
    } else if (!usingLiveEntries && lastRenderWasLive) {
      transcriptReplaySynced = false;
    }
    if (!renderOpts.forceScrollBottom && nextSig === lastTxSig && sameEndpoints) {
      if (
        usingLiveEntries &&
        transcriptReplaySynced &&
        filter === "chat" &&
        expandedFallbackKeys.size > 0
      ) {
        for (const [detEl, foldEntries] of renderedFoldSteps) {
          if (detEl.open) {
            for (const e of foldEntries) {
              expandedStepEntries.add(e);
              collapsedLiveEntries.delete(e);
            }
          } else {
            for (const e of foldEntries) {
              expandedStepEntries.delete(e);
            }
          }
        }
        expandedFallbackKeys.clear();
        collapsedLiveEntries.clear();
      }
      return;
    }

    const scrollH = typeof list.scrollHeight === "number" ? list.scrollHeight : 0;
    const clientH = typeof list.clientHeight === "number" ? list.clientHeight : 0;
    const prevScrollTop = typeof list.scrollTop === "number" ? list.scrollTop : 0;
    const wasNearBottom =
      Boolean(renderOpts.forceScrollBottom) ||
      lastTxSeat !== seat ||
      scrollH - prevScrollTop - clientH < 56;
    lastTxSig = nextSig;
    lastTxSeat = seat;
    lastFirstEntry = firstEntry;
    lastTailEntry = lastEntry;

    /** @param {import("./graph.js").TranscriptItem} entry */
    const fallbackKeyOf = (entry) => `${entry.at}|${entry.kind}|${entry.tool ?? ""}|${entry.text}`;

    // Snapshot live <details> open states before rebuilding DOM (guards against Chromium's async toggle task).
    // Use `lastRenderWasLive` (the source that produced `renderedFoldSteps`), not only the upcoming
    // `usingLiveEntries`, so a pre-toggle click on a fallback fold is captured into `expandedFallbackKeys`
    // before a fallback->live redraw (or a live->fallback redraw) replaces the entry object references (#622).
    const snapshotUsesFallbackKeys = !lastRenderWasLive || !usingLiveEntries;
    for (const [detEl, foldEntries] of renderedFoldSteps) {
      if (detEl.open) {
        for (const e of foldEntries) {
          expandedStepEntries.add(e);
          collapsedLiveEntries.delete(e);
          if (snapshotUsesFallbackKeys) expandedFallbackKeys.add(fallbackKeyOf(e));
        }
      } else {
        for (const e of foldEntries) {
          expandedStepEntries.delete(e);
          expandedFallbackKeys.delete(fallbackKeyOf(e));
          if (lastRenderWasLive && !transcriptReplaySynced) collapsedLiveEntries.add(e);
        }
      }
    }
    if (usingLiveEntries && (expandedStepEntries.size > 0 || collapsedLiveEntries.size > 0)) {
      const liveSet = new Set(rawEntries);
      for (const e of expandedStepEntries) {
        if (!liveSet.has(e)) expandedStepEntries.delete(e);
      }
      for (const e of collapsedLiveEntries) {
        if (!liveSet.has(e)) collapsedLiveEntries.delete(e);
      }
    }
    renderedFoldSteps = new Map();
    lastRenderWasLive = usingLiveEntries;
    const renderGen = ++txRenderGen;

    const turns = groupTranscriptTurns(rawEntries, { isWorking });
    const kindLabel = {
      batolin: "Message via batolin",
      user: "You",
      assistant: "Agent",
      tool_call: "Tool",
      tool_result: "Output",
      progress: "Agent",
      unknown: "Skipped",
    };

    /**
     * @param {import("./graph.js").TranscriptItem} entry
     * @param {string} [overrideKind]
     * @param {string} [extraCls]
     */
    const buildEntryNode = (entry, overrideKind, extraCls = "") => {
      const k = overrideKind ?? entry.kind;
      const isUser = k === "user";
      const isBatolin = k === "batolin";
      const isAgent = k === "assistant";
      const row = document.createElement("div");
      row.className = `tx-row tx-${k}${
        isUser ? " is-user" : isBatolin ? " is-batolin" : isAgent ? " is-agent" : " is-step"
      }${extraCls ? ` ${extraCls}` : ""}`;
      if (k === "unknown") {
        const head = document.createElement("div");
        head.className = "tx-head";
        head.append(t("span", kindLabel.unknown, { className: "tx-role" }));
        if (entry.tool !== null) {
          head.append(t("span", entry.tool, { className: "tx-tool" }));
        }
        if (entry.at !== "") {
          head.append(t("span", formatTranscriptTime(entry.at), { className: "tx-at" }));
        }
        row.append(
          head,
          t("span", entry.text || `Skipped host frame${entry.tool ? ` (${entry.tool})` : ""}`, {
            className: "tx-step-text",
          }),
        );
        return row;
      }
      const head = document.createElement("div");
      head.className = "tx-head";
      head.append(
        t("span", kindLabel[/** @type {keyof typeof kindLabel} */ (k)] ?? k, {
          className: "tx-role",
        }),
      );
      if (entry.tool !== null) {
        head.append(t("span", entry.tool, { className: "tx-tool" }));
      }
      if (entry.at !== "") {
        head.append(t("span", formatTranscriptTime(entry.at), { className: "tx-at" }));
      }
      if (isAgent && (extraCls.includes("is-final") || extraCls.includes("is-promoted"))) {
        const cpBtn = document.createElement("button");
        cpBtn.type = "button";
        cpBtn.className = "tx-copy-btn";
        cpBtn.title = "Copy reply";
        cpBtn.setAttribute("aria-label", "Copy reply");
        cpBtn.append(iconEl(document, "copy", { size: 11 }));
        cpBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          deps.copyText(entry.text, cpBtn);
        });
        head.append(cpBtn);
      }
      if (entry.kind === "assistant") {
        row.append(head, renderPlainText(document, entry.text, { className: "tx-body" }));
      } else {
        row.append(head, t("p", entry.text, { multiline: true, className: "tx-body" }));
      }
      return row;
    };

    /** @param {string} waitText */
    const buildWaitingRow = (waitText) => {
      const row = document.createElement("div");
      row.className = "tx-row tx-waiting";
      row.append(
        t("span", "Waiting for you", { className: "tx-waiting-lbl" }),
        renderPlainText(document, waitText, { className: "tx-waiting-text" }),
      );
      return row;
    };

    /** @param {import("./graph.js").TranscriptFoldSegment} seg */
    const buildActivityFold = (seg) => {
      const det = document.createElement("details");
      det.className = `tx-fold${seg.active ? " is-live" : ""}`;
      det.setAttribute("data-fold-id", seg.id);
      const foldEntries = seg.steps.map((act) => act.entry);
      const foldCollapsedMidReplay =
        usingLiveEntries &&
        !transcriptReplaySynced &&
        collapsedLiveEntries.size > 0 &&
        foldEntries.some((e) => collapsedLiveEntries.has(e));
      const shouldOpen =
        !foldCollapsedMidReplay &&
        foldEntries.some(
          (e) =>
            expandedStepEntries.has(e) ||
            (expandedFallbackKeys.size > 0 && expandedFallbackKeys.has(fallbackKeyOf(e))),
        );
      if (shouldOpen) {
        det.open = true;
        // Relay newly appended steps into expandedStepEntries so single turns past the 200-entry cap stay open.
        for (const e of foldEntries) {
          expandedStepEntries.add(e);
          collapsedLiveEntries.delete(e);
          if (!usingLiveEntries) expandedFallbackKeys.add(fallbackKeyOf(e));
        }
      }
      renderedFoldSteps.set(det, foldEntries);
      det.addEventListener("toggle", () => {
        if (renderGen !== txRenderGen) return;
        if (det.open) {
          for (const e of foldEntries) {
            expandedStepEntries.add(e);
            collapsedLiveEntries.delete(e);
            if (!usingLiveEntries) expandedFallbackKeys.add(fallbackKeyOf(e));
          }
        } else {
          for (const e of foldEntries) {
            expandedStepEntries.delete(e);
            expandedFallbackKeys.delete(fallbackKeyOf(e));
            if (usingLiveEntries && !transcriptReplaySynced) collapsedLiveEntries.add(e);
          }
        }
      });
      const sum = document.createElement("summary");
      sum.className = "tx-fold-sum";
      if (seg.active) {
        const dot = document.createElement("span");
        dot.className = "tx-live-dot";
        sum.append(dot);
      }
      sum.append(t("span", formatFoldLabel(seg), { className: "tx-fold-lbl" }));
      if (seg.toolNames.length > 0) {
        sum.append(t("span", seg.toolNames.join(" / "), { className: "tx-fold-tools" }));
      }
      det.append(sum);

      if (seg.steps.length > 0) {
        const inner = document.createElement("div");
        inner.className = "tx-fold-list";
        for (const act of seg.steps) {
          inner.append(
            buildEntryNode(
              act.entry,
              act.stepKind === "progress" ? "progress" : act.entry.kind,
              "is-nested",
            ),
          );
        }
        det.append(inner);
      }
      return det;
    };

    /** @type {HTMLLIElement[]} */
    const items = [];

    if (filter === "chat") {
      for (let ti = 0; ti < turns.length; ti++) {
        const turn = /** @type {import("./graph.js").TranscriptTurn} */ (turns[ti]);
        const turnLi = document.createElement("li");
        turnLi.className = "tx-turn";
        let hasItems = false;
        if (turn.prompt !== null) {
          turnLi.append(buildEntryNode(turn.prompt));
          hasItems = true;
        }
        for (const seg of turn.segments) {
          if (seg.type === "fold") {
            turnLi.append(buildActivityFold(seg));
            hasItems = true;
          } else if (seg.type === "gap") {
            turnLi.append(buildEntryNode(seg.entry, "unknown"));
            hasItems = true;
          } else if (seg.type === "promoted") {
            turnLi.append(buildEntryNode(seg.entry, "assistant", "is-promoted"));
            hasItems = true;
          } else {
            turnLi.append(buildEntryNode(seg.entry, "assistant", "is-final"));
            hasItems = true;
          }
        }
        if (
          ti === turns.length - 1 &&
          !turn.active &&
          turn.finalReply === null &&
          waitingFor !== ""
        ) {
          turnLi.append(buildWaitingRow(waitingFor));
          hasItems = true;
        }
        if (hasItems) items.push(turnLi);
      }
      if (usingLiveEntries && transcriptReplaySynced && expandedFallbackKeys.size > 0) {
        expandedFallbackKeys.clear();
        collapsedLiveEntries.clear();
      }
    } else if (filter === "tools") {
      for (const turn of turns) {
        for (const entry of turn.raw) {
          if (entry === turn.finalReply || entry === turn.promotedReply) continue;
          const li = document.createElement("li");
          li.className = "tx-turn is-flat";
          const override =
            entry.kind === "assistant"
              ? "progress"
              : entry.kind === "unknown"
                ? "unknown"
                : entry.kind;
          li.append(buildEntryNode(entry, override));
          items.push(li);
        }
      }
    } else {
      for (let ti = 0; ti < turns.length; ti++) {
        const turn = /** @type {import("./graph.js").TranscriptTurn} */ (turns[ti]);
        const turnLi = document.createElement("li");
        turnLi.className = "tx-turn";
        let hasItems = false;
        if (turn.prompt !== null) {
          turnLi.append(buildEntryNode(turn.prompt));
          hasItems = true;
        }
        for (const entry of turn.raw) {
          if (entry === turn.finalReply) {
            turnLi.append(buildEntryNode(entry, "assistant", "is-final"));
          } else if (entry === turn.promotedReply) {
            turnLi.append(buildEntryNode(entry, "assistant", "is-promoted"));
          } else if (entry.kind === "unknown") {
            turnLi.append(buildEntryNode(entry, "unknown"));
          } else if (entry.kind === "assistant") {
            turnLi.append(buildEntryNode(entry, "progress", "is-nested"));
          } else {
            turnLi.append(buildEntryNode(entry, entry.kind, "is-nested"));
          }
          hasItems = true;
        }
        if (
          ti === turns.length - 1 &&
          !turn.active &&
          turn.finalReply === null &&
          waitingFor !== ""
        ) {
          turnLi.append(buildWaitingRow(waitingFor));
          hasItems = true;
        }
        if (hasItems) items.push(turnLi);
      }
    }

    if (items.length === 0) {
      notice.hidden = false;
      notice.className = "tx-notice";
      notice.replaceChildren(
        t(
          "span",
          rawEntries.length === 0
            ? "No transcript entries yet."
            : "No transcript entries match this filter.",
        ),
      );
      list.replaceChildren();
      return;
    }

    notice.hidden = true;
    notice.replaceChildren();
    list.replaceChildren(...items);

    if (renderOpts.forceScrollBottom || wasNearBottom) {
      requestAnimationFrame(() => {
        if (typeof list.scrollHeight === "number") {
          list.scrollTop = list.scrollHeight;
        }
      });
    } else if (prevScrollTop > 0) {
      list.scrollTop = prevScrollTop;
    }
  }

  function renderSeatDrawer() {
    const seat = page.queueSeat;
    if (seat === null) return;
    const line = drawerLine();
    const o = drawerObject(line, seat);
    if (o === undefined) {
      if (subject === "known") {
        subject = "gone";
        transcriptOver();
      }
    } else {
      const back = subject === "gone";
      const session = typeof o["session_id"] === "string" ? o["session_id"] : null;
      subject = "known";
      if (back) {
        // The name may be another session's now: never changed for the person without a word.
        backNote =
          session === null || lastSession === null
            ? "A seat has this name again."
            : session === lastSession
              ? ""
              : "A new session has this name now. What was above was another one's.";
        followSeatTranscript(seat, line);
      }
      lastSession = session;
    }
    const gone = subject === "gone";
    // What there was of it (its queue, its fields) is no more: hidden (app.css).
    const pane = document.getElementById("drawer-overview-pane");
    if (gone) pane?.setAttribute("data-gone", "");
    else pane?.removeAttribute("data-gone");
    const st = gone ? "gone" : stateClass(o?.["state"]);
    const caps = hostCapabilities(o);
    const title = seatTitle(o, seat);
    const hostName = typeof o?.["host"] === "string" && o["host"] !== "" ? o["host"] : "";
    const dev =
      typeof o?.["device_name"] === "string" && o["device_name"] !== ""
        ? o["device_name"]
        : page.localDevice;
    const isForeign = typeof o?.["user"] === "string" && o["user"] !== "" && o["user"] !== page.me;

    el("drawer-host-ic").replaceChildren(iconEl(document, hostIconName(hostName), { size: 16 }));
    el("drawer-seat-name").textContent = visible(title ? `${title} (@${seat})` : `@${seat}`);
    const statePill = el("drawer-seat-state");
    statePill.className = `state-pill st-${st}`;
    statePill.textContent = st;
    el("drawer-seat-sub").textContent = visible(
      gone ? `${line ?? ""}` : `${line ?? ""} · ${hostName || "unknown host"} · ${dev}`,
    );

    const actions = el("drawer-actions");
    actions.replaceChildren();
    if (caps.canAttach && !isForeign && !gone) {
      const enterBtn = document.createElement("button");
      enterBtn.type = "button";
      enterBtn.className = "btn-gold sm";
      enterBtn.title = "Open terminal or copy attach command (seat.enter)";
      enterBtn.append(iconEl(document, "terminal", { size: 12 }), t("span", "Enter"));
      enterBtn.addEventListener("click", () => {
        void enterSeatAction(seat, line ?? "", enterBtn);
      });
      actions.append(enterBtn);
    }
    if (!isForeign && !gone) {
      if (st === "stopped" || st === "idle") {
        const startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = "btn-subtle sm";
        startBtn.title = "Start seat (seat.start)";
        startBtn.append(iconEl(document, "play", { size: 11 }), t("span", "Start"));
        startBtn.addEventListener("click", () => {
          void lifecycleSeatAction("seat.start", seat, line ?? "", startBtn);
        });
        actions.append(startBtn);
      }
      if (st === "working" || st === "starting" || st === "idle") {
        const stopBtn = document.createElement("button");
        stopBtn.type = "button";
        stopBtn.className = "btn-subtle sm";
        stopBtn.title = "Stop seat (seat.stop)";
        stopBtn.append(iconEl(document, "stop", { size: 11 }), t("span", "Stop"));
        stopBtn.addEventListener("click", () => {
          void lifecycleSeatAction("seat.stop", seat, line ?? "", stopBtn);
        });
        actions.append(stopBtn);
      }
      if (st === "failed" || st === "start_failed" || st === "blocked") {
        const clrBtn = document.createElement("button");
        clrBtn.type = "button";
        clrBtn.className = "btn-subtle sm";
        clrBtn.title = "Clear failure (seat.clear)";
        clrBtn.append(iconEl(document, "refresh", { size: 11 }), t("span", "Clear"));
        clrBtn.addEventListener("click", () => {
          void lifecycleSeatAction("seat.clear", seat, line ?? "", clrBtn);
        });
        actions.append(clrBtn);
      }
      const launcherCode = /** @type {{ code?: unknown } | null | undefined} */ (o?.["launcher"])
        ?.code;
      const isRemoteSeat =
        typeof o?.["device_name"] === "string" &&
        o["device_name"] !== "" &&
        o["device_name"] !== page.localDevice;
      const isClearlyUndeclared = launcherCode === "not_declared" || launcherCode === "not_ours";
      if (deps.openRemoveSeatSheet !== undefined && !isRemoteSeat && !isClearlyUndeclared) {
        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.id = "drawer-remove-seat-btn";
        rmBtn.className = "btn-subtle sm";
        rmBtn.title = "Remove seat declaration";
        rmBtn.append(iconEl(document, "close", { size: 11 }), t("span", "Remove"));
        rmBtn.addEventListener("click", () => {
          deps.openRemoveSeatSheet?.(seat, line ?? "");
        });
        actions.append(rmBtn);
      }
    }

    // Question section
    const qSec = el("drawer-question-sec");
    const sq = !isForeign ? seatQuestion(o) : null;
    if (gone) {
      qSec.hidden = false;
      qSec.replaceChildren(
        t("div", "This seat is gone", { className: "drawer-subhead" }),
        t(
          "p",
          `@${visible(seat)} is no longer on line ${visible(line ?? "")}: it was removed, or has another name now.`,
        ),
      );
    } else if (sq !== null) {
      qSec.hidden = false;
      qSec.replaceChildren(
        t("div", sq.title || "Waiting for input", { className: "drawer-subhead" }),
        t("p", sq.detail || sq.text || "", { multiline: true }),
      );
      if (sq.optionItems.length > 0) {
        const ul = document.createElement("ul");
        for (const opt of sq.optionItems) {
          ul.append(t("li", opt.desc ? `${opt.label} — ${opt.desc}` : opt.label));
        }
        qSec.append(ul);
      }
    } else {
      qSec.hidden = true;
      qSec.replaceChildren();
    }

    // Context health & reference links (strictly from spec signals)
    const healthSec = el("drawer-health-sec");
    const ctxVal = !isForeign && o !== undefined ? context(o) : null;
    const health = ctxVal !== null ? contextHealth(ctxVal) : null;
    const refLinks =
      !isForeign && typeof o?.["waiting_for"] === "string" ? parseLinks(o["waiting_for"]) : [];
    if (health !== null || refLinks.length > 0) {
      healthSec.hidden = false;
      healthSec.replaceChildren();
      if (health !== null) {
        const bar = document.createElement("div");
        bar.className = `ctx-health-pill is-${health.tier}`;
        bar.append(t("span", `Context ${health.pct}% · ${health.label}`));
        healthSec.append(bar);
      }
      for (const lk of refLinks.slice(0, 4)) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dec-ref-chip safe-link-btn";
        btn.title = visible(lk.url);
        btn.setAttribute("data-safe-link-host", lk.host);
        btn.append(
          iconEl(document, "link", { size: 10 }),
          t("span", lk.host, { className: "safe-link-host" }),
          ...(lk.label !== "" && lk.label !== lk.host
            ? [t("span", lk.label, { className: "safe-link-label" })]
            : []),
        );
        btn.addEventListener("click", () => {
          openLinkConfirm(lk, { seat, line: line ?? "", title });
        });
        healthSec.append(btn);
      }
    } else {
      healthSec.hidden = true;
      healthSec.replaceChildren();
    }

    // Background tasks (read-only from state object)
    const bgSec = el("drawer-bg-sec");
    const bg = !isForeign ? seatBackground(o) : null;
    if (bg !== null) {
      bgSec.hidden = false;
      bgSec.replaceChildren(
        t("div", `Background tasks (${bg.count})`, { className: "drawer-subhead" }),
        t("p", bg.summary, { className: "hint" }),
      );
    } else {
      bgSec.hidden = true;
      bgSec.replaceChildren();
    }

    // Steps
    const stepsSec = el("drawer-steps-sec");
    const stepsHost = el("drawer-steps");
    const sig = /** @type {Record<string, unknown> | undefined} */ (o?.["signals"]);
    const stepsObj =
      !isForeign && sig?.["steps"] !== null && typeof sig?.["steps"] === "object"
        ? /** @type {{ items?: { text: string, done?: boolean, active?: boolean }[] }} */ (
            sig["steps"]
          )
        : null;
    if (stepsObj?.items && stepsObj.items.length > 0) {
      stepsSec.hidden = false;
      stepsHost.replaceChildren(
        ...stepsObj.items.map((item) => {
          const row = document.createElement("div");
          row.className = `ov-insp-step${item.done ? " is-done" : item.active ? " is-now" : ""}`;
          row.append(
            iconEl(document, item.done ? "check" : item.active ? "pulse" : "clock", { size: 11 }),
            t("span", item.text),
          );
          return row;
        }),
      );
    } else {
      stepsSec.hidden = true;
      stepsHost.replaceChildren();
    }

    // Latest completion result card (read-only)
    const resSec = el("drawer-result-sec");
    resSec.hidden = true;
    resSec.replaceChildren();

    // Full state object metadata
    const detailDl = el("drawer-detail");
    detailDl.replaceChildren();
    if (o !== undefined) {
      const row = seatRow(/** @type {never} */ (o));
      for (const [k, v] of row.cells) {
        detailDl.append(t("dt", k), t("dd", v));
      }
    }

    // Ephemeral section unused in 0034
    const ephSec = el("drawer-ephemeral-sec");
    ephSec.hidden = true;
    ephSec.replaceChildren();

    // Composer: disabled cleanly (sending not listed in 0034 API)
    const inp = /** @type {HTMLTextAreaElement} */ (el("drawer-compose-input"));
    const sendBtn = /** @type {HTMLButtonElement} */ (el("drawer-compose-send"));
    const attachBtn = /** @type {HTMLButtonElement} */ (el("drawer-compose-attach"));
    const nowChk = /** @type {HTMLInputElement} */ (el("drawer-compose-now"));
    inp.disabled = true;
    inp.value = "";
    inp.placeholder = SENDING_UNAVAILABLE_MESSAGE;
    sendBtn.disabled = true;
    attachBtn.disabled = true;
    nowChk.disabled = true;
    el("drawer-compose-hint").textContent = SENDING_UNAVAILABLE_MESSAGE;
  }

  return {
    openSeatDrawer,
    closeDrawer,
    closeLinkConfirm,
    isLinkConfirmOpen,
    setDrawerTab,
    renderSeatDrawer,
    renderSeatTranscript,
    followSeatTranscript,
    stopSeatTranscript,
    connected,
    disconnected,
    transcriptEnded,
    transcriptEvent,
    enterSeatAction,
    lifecycleSeatAction,
    loadQueue,
  };
}
