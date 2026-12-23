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
  seatCompletion,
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
import {
  formatDurationShort,
  formatRelativeShort,
  renderPlainText,
  textElement,
  visible,
} from "./text.js";
import { extractWorktreeStatus, parseLinks } from "./threads.js";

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
    const wide = window.matchMedia("(min-width: 820px)").matches;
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
          ? `${seat} 当前无可接入方式（no_attach）`
          : `进入失败（${r.error.code}${r.error.message ? `：${r.error.message}` : ""}）`;
      deps.showReceipt(detail, true);
      if (btn !== null) triggerShake(btn);
      return;
    }
    const parsed = parseSeatEnterResult(r.result);
    if (parsed === null) {
      deps.showReceipt("seat.enter 返回格式无法识别", true);
      return;
    }
    if (parsed.opened) {
      if (btn !== null) {
        morphButtonInPlace(btn, [iconEl(document, "check", { size: 11 }), t("span", "已打开终端")]);
      }
      deps.showReceipt(`已在终端打开 @${seat}`);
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
          ? `在 ${parsed.command.device_name} 上运行：`
          : "已复制接入命令：";
      deps.showReceipt(`${whereHint}${shell}`);
      return;
    }
    deps.showReceipt(`${seat} 未返回可复制的接入命令`, true);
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
        const msg = r.error.message ? `：${r.error.message}` : "";
        deps.showReceipt(`${op} 失败（${r.error.code}${msg}）`, true);
        if (btn !== null) triggerShake(btn);
        return;
      }
      const label =
        op === "seat.start" ? "已恢复启动" : op === "seat.stop" ? "已暂停" : "已清除故障并重试";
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
      list.replaceChildren(t("li", "队列为空", { className: "hint" }));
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
    scopeEl.textContent = `${caps.host} · 只读会话`;

    if (isForeign) {
      notice.hidden = false;
      notice.className = "tx-notice is-warn";
      notice.replaceChildren(
        iconEl(document, "lock", { size: 12 }),
        t("span", "跨用户隐私边界（§6.2）：不读取其他协作者的会话记录。"),
      );
      list.replaceChildren();
      return;
    }

    if (page.transcriptError !== null || (isRemote && rawEntries.length === 0)) {
      notice.hidden = false;
      notice.className = "tx-notice";
      const errCode = page.transcriptError?.code ?? "not_local";
      const dev = typeof o?.["device_name"] === "string" ? o["device_name"] : "远端设备";
      const msg =
        errCode === "not_local"
          ? `该席位运行在 ${dev} 上（not_local）：会话记录仅在本机可读，可点击「进入」复制接入命令。`
          : `无法读取会话记录（${errCode}${page.transcriptError?.message ? `：${page.transcriptError.message}` : ""}）。`;
      const enterBtn = document.createElement("button");
      enterBtn.type = "button";
      enterBtn.className = "btn-subtle sm";
      enterBtn.append(iconEl(document, "terminal", { size: 11 }), t("span", "获取进入命令"));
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
      list.replaceChildren(t("li", "暂无会话记录条目。", { className: "hint" }));
      return;
    }

    const items = shown.map((entry) => {
      const li = document.createElement("li");
      li.className = `tx-item is-${entry.kind}`;
      const meta = document.createElement("div");
      meta.className = "tx-meta";
      const roleLbl =
        entry.kind === "user"
          ? "操作者"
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
    const hostName = typeof o?.["host"] === "string" ? o["host"] : caps.host;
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
    el("drawer-seat-sub").textContent = visible(`${line ?? ""} · ${hostName} · ${dev}`);

    const actions = el("drawer-actions");
    actions.replaceChildren();
    if (caps.canAttach && !isForeign) {
      const enterBtn = document.createElement("button");
      enterBtn.type = "button";
      enterBtn.className = "btn-gold sm";
      enterBtn.title = "调用 seat.enter 打开终端或复制接入命令";
      enterBtn.append(iconEl(document, "terminal", { size: 12 }), t("span", "进入"));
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
        startBtn.title = "恢复 / 启动声明席位 (seat.start)";
        startBtn.append(iconEl(document, "play", { size: 11 }), t("span", "启动"));
        startBtn.addEventListener("click", () => {
          void lifecycleSeatAction("seat.start", seat, line ?? "", startBtn);
        });
        actions.append(startBtn);
      }
      if (st === "working" || st === "starting" || st === "idle") {
        const stopBtn = document.createElement("button");
        stopBtn.type = "button";
        stopBtn.className = "btn-subtle sm";
        stopBtn.title = "停止并暂停声明席位 (seat.stop)";
        stopBtn.append(iconEl(document, "stop", { size: 11 }), t("span", "停止"));
        stopBtn.addEventListener("click", () => {
          void lifecycleSeatAction("seat.stop", seat, line ?? "", stopBtn);
        });
        actions.append(stopBtn);
      }
      if (st === "failed" || st === "start_failed" || st === "blocked") {
        const clrBtn = document.createElement("button");
        clrBtn.type = "button";
        clrBtn.className = "btn-subtle sm";
        clrBtn.title = "清除故障状态 (seat.clear)";
        clrBtn.append(iconEl(document, "refresh", { size: 11 }), t("span", "清除"));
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
        t("div", sq.title || "等待人工处理", { className: "drawer-subhead" }),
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

    // Context health & worktree telemetry (strictly from spec signals)
    const healthSec = el("drawer-health-sec");
    const ctxVal = !isForeign ? context(o) : null;
    const health = ctxVal !== null ? contextHealth(ctxVal) : null;
    const wt = !isForeign ? extractWorktreeStatus(o) : null;
    const refLinks =
      !isForeign && typeof o?.["waiting_for"] === "string" ? parseLinks(o["waiting_for"]) : [];
    if (health !== null || wt !== null || refLinks.length > 0) {
      healthSec.hidden = false;
      healthSec.replaceChildren();
      if (health !== null) {
        const bar = document.createElement("div");
        bar.className = `ctx-health-pill is-${health.tier}`;
        bar.append(t("span", `上下文用量 ${health.pct}% · ${health.label}`));
        healthSec.append(bar);
      }
      if (wt !== null) {
        healthSec.append(
          t("span", `git: ${wt.branch}${wt.dirty ? ` (${wt.dirtyCount} 处未提交)` : " (干净)"}`, {
            className: "badge-muted mono",
          }),
        );
      }
      for (const lk of refLinks.slice(0, 4)) {
        const a = document.createElement("a");
        a.className = "dec-ref-chip";
        a.href = lk.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.append(iconEl(document, "link", { size: 10 }), t("span", `${lk.provider} · ${lk.label}`));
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
        t("div", `后台任务 (${bg.count})`, { className: "drawer-subhead" }),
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
    const comp = !isForeign ? seatCompletion(o) : null;
    if (comp !== null && comp.body !== "") {
      resSec.hidden = false;
      const head = document.createElement("div");
      head.className = "dr-head";
      const dur = formatDurationShort(comp.durationMs);
      head.append(t("span", `${comp.title}${dur ? ` · ${dur}` : ""}`, { className: "dr-badge" }));
      resSec.replaceChildren(
        head,
        renderPlainText(document, comp.body, {
          collapsible: true,
          collapseLines: 14,
        }),
      );
    } else {
      resSec.hidden = true;
      resSec.replaceChildren();
    }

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
