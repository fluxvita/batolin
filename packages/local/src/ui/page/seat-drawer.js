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
  groupTranscriptTurns,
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
import { renderPlainText, textElement, visible } from "./text.js";
import { parseLinks } from "./threads.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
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
 *   draw: () => void,
 * }} deps
 */
export function createSeatDrawerController(deps) {
  const { page, el } = deps;
  /** @type {HTMLElement | null} */
  let lastFocusBeforeDrawer = null;
  let lastTxSig = "";
  /** @type {string | null} */
  let lastTxSeat = null;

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

  /** Formats an ISO timestamp into local `HH:MM:SS` for transcript lines.
   * @param {string} rawAt
   */
  function fmtTxTime(rawAt) {
    if (!rawAt) return "";
    const ms = Date.parse(rawAt);
    if (Number.isFinite(ms)) {
      const d = new Date(ms);
      const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }
    return rawAt.slice(11, 19) || rawAt;
  }

  /** @param {{ forceScrollBottom?: boolean }} [renderOpts] */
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
    const rawEntries =
      page.transcriptEntries.length > 0
        ? page.transcriptEntries
        : normalizeTranscript(sig?.["transcript"]);

    badge.hidden = rawEntries.length === 0;
    badge.textContent = String(rawEntries.length);

    const caps = hostCapabilities(o);
    scopeEl.textContent =
      rawEntries.length > 0
        ? `${caps.host} · read-only (${rawEntries.length})`
        : `${caps.host} · read-only`;

    if (isForeign) {
      const nextSig = `foreign|${line ?? ""}|${seat}`;
      if (nextSig === lastTxSig) return;
      lastTxSig = nextSig;
      lastTxSeat = seat;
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
    const lastEntry = rawEntries[rawEntries.length - 1];
    const nextSig = `${line ?? ""}|${seat}|${filter}|${isWorking ? 1 : 0}|${rawEntries.length}|${lastEntry?.at ?? ""}|${lastEntry?.kind ?? ""}|${lastEntry?.tool ?? ""}|${lastEntry?.phase ?? ""}|${lastEntry?.text.length ?? 0}`;
    if (!renderOpts.forceScrollBottom && nextSig === lastTxSig) return;

    const scrollH = typeof list.scrollHeight === "number" ? list.scrollHeight : 0;
    const clientH = typeof list.clientHeight === "number" ? list.clientHeight : 0;
    const prevScrollTop = typeof list.scrollTop === "number" ? list.scrollTop : 0;
    const wasNearBottom =
      Boolean(renderOpts.forceScrollBottom) ||
      lastTxSeat !== seat ||
      scrollH - prevScrollTop - clientH < 56;
    lastTxSig = nextSig;
    lastTxSeat = seat;

    const turns = groupTranscriptTurns(rawEntries, { isWorking });
    const kindLabel = {
      batolin: "You",
      user: "You",
      assistant: "Agent",
      tool_call: "Tool",
      tool_result: "Output",
      progress: "Progress",
      unknown: "System",
    };

    /**
     * @param {import("./graph.js").TranscriptItem} entry
     * @param {string} [overrideKind]
     * @param {string} [extraCls]
     */
    const buildEntryNode = (entry, overrideKind, extraCls = "") => {
      const k = overrideKind ?? entry.kind;
      const isUser = k === "user" || k === "batolin";
      const isAgent = k === "assistant";
      const row = document.createElement("div");
      row.className = `tx-row tx-${k}${isUser ? " is-user" : isAgent ? " is-agent" : " is-step"}${extraCls ? ` ${extraCls}` : ""}`;
      if (k === "unknown") {
        row.append(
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
        head.append(t("span", fmtTxTime(entry.at), { className: "tx-at" }));
      }
      if (isAgent && extraCls.includes("is-final")) {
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

    /** @param {import("./graph.js").TranscriptTurn} turn */
    const buildActivityFold = (turn) => {
      const det = document.createElement("details");
      det.className = `tx-fold${turn.active ? " is-live" : ""}`;
      const sum = document.createElement("summary");
      sum.className = "tx-fold-sum";
      const totalSteps = turn.toolCount + turn.progressCount || turn.activities.length;
      const stepUnit = totalSteps === 1 ? "step" : "steps";
      const label = turn.active
        ? totalSteps > 0
          ? `Working · ${totalSteps} ${stepUnit}`
          : "Working"
        : `${totalSteps} ${stepUnit}`;
      if (turn.active) {
        const dot = document.createElement("span");
        dot.className = "tx-live-dot";
        sum.append(dot);
      }
      sum.append(t("span", label, { className: "tx-fold-lbl" }));
      if (turn.toolNames.length > 0) {
        sum.append(t("span", turn.toolNames.join(" / "), { className: "tx-fold-tools" }));
      }
      det.append(sum);

      if (turn.activities.length > 0) {
        const inner = document.createElement("div");
        inner.className = "tx-fold-list";
        for (const act of turn.activities) {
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
      for (const turn of turns) {
        const turnLi = document.createElement("li");
        turnLi.className = "tx-turn";
        let hasItems = false;
        if (turn.prompt !== null) {
          turnLi.append(buildEntryNode(turn.prompt));
          hasItems = true;
        }
        if (turn.activities.length > 0 || turn.active) {
          turnLi.append(buildActivityFold(turn));
          hasItems = true;
        }
        for (const note of turn.publicNotes) {
          const pNote = document.createElement("div");
          pNote.className = "tx-public-line";
          pNote.append(renderPlainText(document, note.text, { className: "tx-body" }));
          turnLi.append(pNote);
          hasItems = true;
        }
        if (turn.finalReply !== null) {
          turnLi.append(buildEntryNode(turn.finalReply, "assistant", "is-final"));
          hasItems = true;
        }
        if (hasItems) items.push(turnLi);
      }
    } else if (filter === "tools") {
      for (const turn of turns) {
        for (const act of turn.activities) {
          const li = document.createElement("li");
          li.className = "tx-turn is-flat";
          li.append(
            buildEntryNode(act.entry, act.stepKind === "progress" ? "progress" : act.entry.kind),
          );
          items.push(li);
        }
      }
    } else {
      for (const turn of turns) {
        const turnLi = document.createElement("li");
        turnLi.className = "tx-turn";
        let hasItems = false;
        if (turn.prompt !== null) {
          turnLi.append(buildEntryNode(turn.prompt));
          hasItems = true;
        }
        for (const act of turn.activities) {
          turnLi.append(
            buildEntryNode(
              act.entry,
              act.stepKind === "progress" ? "progress" : act.entry.kind,
              "is-nested",
            ),
          );
          hasItems = true;
        }
        if (turn.finalReply !== null) {
          turnLi.append(buildEntryNode(turn.finalReply, "assistant", "is-final"));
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
        const a = document.createElement("a");
        a.className = "dec-ref-chip";
        a.href = lk.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.title = visible(lk.url);
        a.append(iconEl(document, "link", { size: 10 }), t("span", lk.url));
        healthSec.append(a);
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
