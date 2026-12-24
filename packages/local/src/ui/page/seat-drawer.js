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
  hostCapabilities,
  normalizeTranscript,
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
import { formatRelativeShort, renderPlainText, textElement, visible } from "./text.js";
import { parseLinks, parseSafeLinkUrl } from "./threads.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

const LINK_CONFIRM_ARM_MS = 400;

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
 *   draw: () => void,
 *   linkConfirmArmMs?: number,
 * }} deps
 */
export function createSeatDrawerController(deps) {
  const { page, el } = deps;
  /** @type {HTMLElement | null} */
  let lastFocusBeforeDrawer = null;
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
    if (wide || tab === "transcript") renderSeatTranscript();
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
    showOverlaySurface(el("seat-drawer"), el("drawer-backdrop"));
    renderSeatDrawer();
    void loadQueue();
    followSeatTranscript(seat, targetLine);
    setDrawerTab(page.drawerTab);
    deps.draw();
  }

  function closeDrawer() {
    closeLinkConfirm(false);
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

  function renderSeatTranscript() {
    const seat = page.queueSeat;
    const list = el("drawer-tx-list");
    const notice = el("drawer-tx-notice");
    const badge = el("drawer-tx-badge");
    const scopeEl = el("drawer-tx-scope");
    if (seat === null) return;

    const o = drawerObject(drawerLine(), seat);
    const isRemote =
      typeof o?.["device_name"] === "string" &&
      o["device_name"] !== "" &&
      o["device_name"] !== page.localDevice;
    const isForeign = typeof o?.["user"] === "string" && o["user"] !== "" && o["user"] !== page.me;
    const sig = /** @type {Record<string, unknown> | undefined} */ (o?.["signals"]);
    const rawEntries =
      page.transcriptEntries.length > 0
        ? page.transcriptEntries
        : normalizeTranscript(sig?.["transcript"]);

    badge.hidden = rawEntries.length === 0;
    badge.textContent = String(rawEntries.length);

    const caps = hostCapabilities(o);
    scopeEl.textContent = `${caps.host} · read-only`;

    if (isForeign) {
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
      notice.hidden = false;
      notice.className = "tx-notice";
      const errCode = page.transcriptError?.code ?? "not_local";
      const dev = typeof o?.["device_name"] === "string" ? o["device_name"] : "remote device";
      const msg =
        errCode === "not_local"
          ? `Runs on ${dev} (not_local): transcripts are readable locally only. Click Enter to copy the attach command.`
          : `Unable to read transcript (${errCode}${page.transcriptError?.message ? `: ${page.transcriptError.message}` : ""}).`;
      const enterBtn = document.createElement("button");
      enterBtn.type = "button";
      enterBtn.className = "btn-subtle sm";
      enterBtn.append(iconEl(document, "terminal", { size: 11 }), t("span", "Get attach command"));
      enterBtn.addEventListener("click", () => {
        void enterSeatAction(seat, page.line ?? "", enterBtn);
      });
      notice.replaceChildren(iconEl(document, "server", { size: 12 }), t("span", msg), enterBtn);
      list.replaceChildren();
      return;
    }

    notice.hidden = true;
    notice.replaceChildren();

    const filter = page.transcriptFilter;
    const shown = rawEntries.filter((e) => {
      if (filter === "chat")
        return e.kind === "user" || e.kind === "assistant" || e.kind === "batolin";
      if (filter === "tools") return e.kind === "tool_call" || e.kind === "tool_result";
      return true;
    });

    if (shown.length === 0) {
      list.replaceChildren(t("li", "No transcript entries yet.", { className: "hint" }));
      return;
    }

    const items = shown.map((entry) => {
      const li = document.createElement("li");
      li.className = `tx-item is-${entry.kind}`;
      const meta = document.createElement("div");
      meta.className = "tx-meta";
      const roleLbl =
        entry.kind === "user"
          ? "Operator"
          : entry.kind === "assistant"
            ? (seatTitle(o, seat) ?? `@${seat}`)
            : entry.kind === "unknown"
              ? `unknown${entry.tool ? ` (${entry.tool})` : ""}`
              : entry.tool || entry.kind;
      meta.append(
        t("span", roleLbl, { className: "tx-role" }),
        ...(entry.at
          ? [t("span", formatRelativeShort(entry.at), { className: "tx-at mono" })]
          : []),
      );
      li.append(meta);
      if (entry.kind === "assistant") {
        li.append(renderPlainText(document, entry.text, { className: "tx-body" }));
      } else {
        li.append(t("div", entry.text, { className: "tx-body", multiline: true }));
      }
      return li;
    });
    list.replaceChildren(...items);
  }

  function renderSeatDrawer() {
    const seat = page.queueSeat;
    if (seat === null) return;
    const line = drawerLine();
    const o = drawerObject(line, seat);
    const st = stateClass(o?.["state"]);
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
      `${line ?? ""} · ${hostName || "unknown host"} · ${dev}`,
    );

    const actions = el("drawer-actions");
    actions.replaceChildren();
    if (caps.canAttach && !isForeign) {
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
    if (!isForeign) {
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
    }

    // Question section
    const qSec = el("drawer-question-sec");
    const sq = !isForeign ? seatQuestion(o) : null;
    if (sq !== null) {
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
    const ctxVal = !isForeign ? context(o) : null;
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
    enterSeatAction,
    lifecycleSeatAction,
    loadQueue,
  };
}
