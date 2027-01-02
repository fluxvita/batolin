// Changing a seat's session or rolling over with a deterministic handoff brief from the page
// (spec §4.13/§4.14, decision 0057, #736, #1229).
// Pure DOM nodes only; 100% CSP safe.
// External names (session, account, seat title) use `quoted` from `text.js` on indented lines.

import { isProtectedRebindSeat, seatDisplayInfo } from "./graph.js";
import { hostIconName, iconEl } from "./icons.js";
import { hideOverlaySurface, showOverlaySurface } from "./motion.js";
import {
  buildHandoffParams,
  buildRebindParams,
  buildTerminalRebindCommand,
  describeDisabledSessionReason,
  describeSeatRebindConsequences,
  describeWasSeat,
  FRESH_START_CHOICE,
  formatWasSeatDay,
  normalizeSeatBrief,
  normalizeSessionListResult,
  normalizeWasSeat,
  renderHandoffBriefSection,
  validateHandoffBriefDraft,
} from "./seat-handoff.js";
import { quoted, textElement, visible } from "./text.js";

export {
  buildRebindParams,
  buildTerminalRebindCommand,
  describeDisabledSessionReason,
  describeSeatRebindConsequences,
  describeWasSeat,
  formatWasSeatDay,
  normalizeSessionListResult,
  normalizeWasSeat,
};

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/** @param {string} tag @param {string} [cls] */
function h(tag, cls = "") {
  const node = document.createElement(tag);
  if (cls !== "") node.className = cls;
  return node;
}

/**
 * @typedef {import("./seat-handoff.js").WasSeatInfo} WasSeatInfo
 * @typedef {import("./seat-handoff.js").OpenSessionItem} OpenSessionItem
 * @typedef {import("./seat-handoff.js").NormalizedSeatBrief} NormalizedSeatBrief
 */

/**
 * @param {{
 *   page: any,
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   captureFocusTarget: () => HTMLElement | null,
 *   restoreFocusTarget: (node: HTMLElement | null) => void,
 *   copyText: (text: string, btn?: HTMLElement | null) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   onSeatRebound?: (line: string, seat: string) => Promise<void> | void,
 *   draw: () => void,
 * }} deps
 */
export function createSeatRebindController(deps) {
  const { page } = deps;
  let open = false;
  let writing = false;
  let openSeq = 0;
  let probeSeq = 0;
  /** @type {HTMLElement | null} */
  let lastFocus = null;

  function sheetEl() {
    return /** @type {HTMLElement | null} */ (document.getElementById("seat-rebind-sheet"));
  }
  function backdropEl() {
    return /** @type {HTMLElement | null} */ (document.getElementById("seat-rebind-backdrop"));
  }

  /** @param {string} line @param {string} seat */
  function findSeatObject(line, seat) {
    if (line === page.line && page.status?.objects instanceof Map) {
      const hit = page.status.objects.get(seat);
      if (hit !== undefined) return hit;
    }
    const snap = page.allLines instanceof Map ? page.allLines.get(line) : undefined;
    return snap?.objects instanceof Map ? snap.objects.get(seat) : undefined;
  }

  /** @param {string} line @param {string} seat */
  async function fetchSeatBrief(line, seat) {
    const r = await deps.ask("seat.brief", { seat }, line).catch(() => null);
    return r?.ok ? normalizeSeatBrief(r.result) : null;
  }

  /** @param {string} eyebrow @param {string} heading */
  function buildHeader(eyebrow, heading) {
    const head = h("div", "prop-head");
    const left = h("div", "prop-head-left");
    left.append(t("p", eyebrow, { className: "eyebrow" }), t("h2", heading));
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ic-btn";
    closeBtn.title = "Close (Esc)";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.append(iconEl(document, "close", { size: 14 }));
    closeBtn.addEventListener("click", () => {
      if (!writing) closeRebindSeatSheet();
    });
    head.append(left, closeBtn);
    return head;
  }

  /** @param {boolean} [restoreFocus] */
  function closeRebindSeatSheet(restoreFocus = true) {
    if (!open) return;
    open = false;
    writing = false;
    openSeq++;
    const sheet = sheetEl();
    const backdrop = backdropEl();
    if (sheet !== null && backdrop !== null) {
      hideOverlaySurface(sheet, backdrop);
    }
    if (restoreFocus) deps.restoreFocusTarget(lastFocus);
    lastFocus = null;
  }

  function isRebindSeatOpen() {
    return open;
  }

  function isRebindSeatWriting() {
    return writing;
  }

  /**
   * Probes `session.list` once so `"Change session"` is offered only when the local process
   * supports `session.list` (0057 §7, spec §4.13).
   */
  async function probeSupport() {
    if (!page.connected) return;
    const mySeq = ++probeSeq;
    const r = await deps.ask("session.list", {});
    if (mySeq !== probeSeq) return;
    const prev = page.sessionListSupported;
    if (r?.ok) {
      page.sessionListSupported = true;
    } else if (r?.error?.code === "unknown_op" || r?.error?.code === "not_listed") {
      page.sessionListSupported = false;
    }
    if (page.sessionListSupported !== prev) {
      deps.draw();
    }
  }

  /**
   * @param {string} line
   * @param {string} seat
   * @param {"hub" | "manage" | "not_allowed"} reason
   * @param {string | undefined} [detailMessage]
   * @param {(() => void) | undefined} [onBack]
   * @param {NormalizedSeatBrief | null | undefined} [seatBrief]
   */
  function renderTerminalOnly(line, seat, reason, detailMessage, onBack, seatBrief = null) {
    const sheet = sheetEl();
    if (sheet === null) return;
    const body = h("div", "sf-confirm");
    const why =
      reason === "hub"
        ? `${line}:${seat} is the hub of line ${line} (star.hub). Its session is changed in a terminal, not from the page.`
        : reason === "manage"
          ? `${line}:${seat} has management rights on line ${line}. Its session is changed in a terminal, not from the page.`
          : detailMessage ||
            `${line}:${seat} cannot have its session changed from the page. Run this command in a terminal instead.`;
    body.append(t("p", why, { className: "sf-warn" }));

    if (seatBrief !== null) {
      body.append(
        renderHandoffBriefSection({
          seatBrief,
          allowSendToggle: false,
          copyText: deps.copyText,
          showReceipt: deps.showReceipt,
        }).el,
      );
    }

    const cmd = buildTerminalRebindCommand(line, seat);
    const termBox = h("div", "sf-term-box");
    termBox.append(
      t("p", "Run in a terminal (find open session IDs with batolin session ls):", {
        className: "sf-label",
      }),
      t("pre", cmd, { className: "sf-term-cmd mono" }),
      t("p", "Replace SESSION_ID before you run it.", { className: "sf-hint" }),
    );
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.id = "sr-copy-terminal-cmd-btn";
    copyBtn.className = "btn-subtle sm";
    copyBtn.append(iconEl(document, "copy", { size: 11 }), t("span", "Copy command"));
    copyBtn.addEventListener("click", () => deps.copyText(cmd, copyBtn));
    termBox.append(copyBtn);
    body.append(termBox);

    if (seatBrief?.actions.fresh_start_command) {
      const freshCmd = seatBrief.actions.fresh_start_command;
      const freshBox = h("div", "sf-term-box");
      freshBox.append(
        t("p", "Or start a fresh declared session in a terminal:", {
          className: "sf-label",
        }),
        t("pre", freshCmd, { className: "sf-term-cmd is-fresh-cmd mono" }),
      );
      const copyFreshBtn = document.createElement("button");
      copyFreshBtn.type = "button";
      copyFreshBtn.id = "sr-copy-fresh-cmd-btn";
      copyFreshBtn.className = "btn-subtle sm";
      copyFreshBtn.append(
        iconEl(document, "copy", { size: 11 }),
        t("span", "Copy fresh-start command"),
      );
      copyFreshBtn.addEventListener("click", () => deps.copyText(freshCmd, copyFreshBtn));
      freshBox.append(copyFreshBtn);
      body.append(freshBox);
    }

    const foot = h("div", "prop-foot");
    if (typeof onBack === "function") {
      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "btn-subtle sm";
      backBtn.textContent = "Back";
      backBtn.addEventListener("click", () => {
        if (!writing) onBack();
      });
      foot.append(backBtn);
    }
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn-subtle sm";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", () => closeRebindSeatSheet());
    foot.append(closeBtn);

    sheet.replaceChildren(
      buildHeader("CHANGE SESSION", `Change session for ${line}:${seat}`),
      body,
      foot,
    );
  }

  /**
   * @param {string} heading
   * @param {string} message
   */
  function renderUnavailable(heading, message) {
    const sheet = sheetEl();
    if (sheet === null) return;
    const body = h("div", "sf-confirm");
    body.append(t("p", message, { className: "sf-warn" }));
    const foot = h("div", "prop-foot");
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn-subtle sm";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", () => closeRebindSeatSheet());
    foot.append(closeBtn);
    sheet.replaceChildren(buildHeader("CHANGE SESSION", heading), body, foot);
  }

  /**
   * Step 2: Consequence confirmation before `seat.handoff` / `seat.rebind` (0057 §2 & §7).
   * @param {{
   *   line: string,
   *   seat: string,
   *   mode?: "rebind" | "fresh_start" | undefined,
   *   chosen: OpenSessionItem | null,
   *   sessions: OpenSessionItem[],
   *   more: number,
   *   expectInstance: string | null,
   *   seatBrief?: NormalizedSeatBrief | null | undefined,
   *   sendBrief?: boolean | undefined,
   *   briefText?: string | undefined,
   *   briefExpanded?: boolean | undefined,
   *   returnPick?: {
   *     line: string,
   *     seat: string,
   *     selectedId: string,
   *     seatBrief?: NormalizedSeatBrief | null | undefined,
   *     sendBrief?: boolean | undefined,
   *     briefText?: string | undefined,
   *     briefExpanded?: boolean | undefined,
   *   } | undefined,
   *   instanceChangedNotice?: boolean | undefined,
   *   errorMessage?: string | null | undefined,
   * }} state
   */
  function renderConfirmStep(state) {
    const sheet = sheetEl();
    if (sheet === null) return;
    const mode = state.mode === "fresh_start" ? "fresh_start" : "rebind";
    const seatBrief = state.seatBrief ?? null;
    const sendBrief =
      seatBrief !== null &&
      (typeof state.sendBrief === "boolean" ? state.sendBrief : mode === "fresh_start");
    const briefText =
      typeof state.briefText === "string" ? state.briefText : (seatBrief?.brief ?? "");
    const seatObj = findSeatObject(state.line, state.seat);
    const info = seatDisplayInfo(seatObj, state.seat, page.localDevice);
    const body = h("div", "sf-confirm");

    if (state.instanceChangedNotice) {
      const warn = t(
        "p",
        `${state.line}:${state.seat} changed sessions while you were reviewing. Nothing was changed — review the updated state below and confirm again.`,
        { className: "sf-warn" },
      );
      warn.setAttribute("role", "alert");
      body.append(warn);
    }
    if (state.errorMessage) {
      const errEl = t("p", state.errorMessage, { className: "sf-field-err" });
      errEl.setAttribute("role", "alert");
      body.append(errEl);
    }

    // 0057 §2: Seat address `<line>:<seat>` is primary; seat name is secondary context only.
    body.append(
      t("p", "Seat:", { className: "confirm-label" }),
      t("p", `${state.line}:${state.seat}`, { className: "confirm-quoted-name mono" }),
    );
    if (info.title !== null) {
      body.append(
        t("p", "Current seat name (unchanged):", { className: "sf-hint" }),
        t("p", quoted(info.title), { className: "confirm-quoted-name mono" }),
      );
    }

    if (mode === "fresh_start") {
      body.append(
        t("p", "New session to start:", { className: "confirm-label" }),
        t("p", "Fresh declared launcher session (0% context)", {
          className: "confirm-quoted-name mono",
        }),
      );
    } else if (state.chosen !== null) {
      body.append(t("p", "New session to assign:", { className: "confirm-label" }));
      const sessSummary = [
        state.chosen.host,
        state.chosen.session_id,
        state.chosen.busy === true ? "busy" : state.chosen.busy === false ? "idle" : null,
        state.chosen.cwd,
      ]
        .filter((x) => x !== null && x !== "")
        .join(" · ");
      body.append(t("p", sessSummary, { className: "confirm-quoted-name mono" }));
      if (state.chosen.session_name !== null && state.chosen.session_name !== "") {
        body.append(
          t("p", `Session title: ${quoted(state.chosen.session_name)}`, {
            className: "confirm-quoted-name mono",
          }),
        );
      }
      if (state.chosen.account_label !== null && state.chosen.account_label.trim() !== "") {
        body.append(
          t("p", `Account: ${quoted(state.chosen.account_label)}`, {
            className: "confirm-quoted-name mono",
          }),
        );
      }
      if (state.chosen.was_seat !== null) {
        body.append(
          t("p", describeWasSeat(state.chosen.was_seat, { canSelect: true }).summary, {
            className: "sf-hint",
          }),
        );
      }
    }

    body.append(t("p", "What happens when you confirm:", { className: "confirm-label" }));
    const list = h("ul", "confirm-impact-list");
    const impactItems =
      mode === "fresh_start"
        ? [
            {
              text: `batolin starts a fresh declared session for ${state.line}:${state.seat} now.`,
            },
            {
              text: "The seat's queue, name, description, and rules stay unchanged.",
            },
          ]
        : describeSeatRebindConsequences(state.line, state.seat, seatObj);
    for (const item of impactItems) {
      const li = h("li", "confirm-impact-item");
      li.append(t("span", item.text));
      if ("quotedName" in item && item.quotedName !== undefined) {
        li.append(t("p", item.quotedName, { className: "confirm-quoted-name mono" }));
      }
      list.append(li);
    }
    if (seatBrief !== null) {
      const briefLi = h("li", "confirm-impact-item");
      briefLi.append(
        t(
          "span",
          sendBrief
            ? "Queues the handoff brief as a turn-end person message for the new session."
            : "Does not queue a handoff brief (you can paste a copied brief directly).",
        ),
      );
      list.append(briefLi);
    }
    body.append(list);

    const returnPick = state.returnPick ?? {
      line: state.line,
      seat: state.seat,
      selectedId: mode === "fresh_start" ? FRESH_START_CHOICE : (state.chosen?.session_id ?? ""),
      seatBrief,
      sendBrief,
      briefText,
      briefExpanded: state.briefExpanded,
    };

    const foot = h("div", "prop-foot");
    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "btn-subtle sm";
    backBtn.textContent = "Back";
    backBtn.addEventListener("click", () => {
      if (!writing) {
        renderPickStep({
          line: returnPick.line,
          seat: returnPick.seat,
          sessions: state.sessions,
          more: state.more,
          selectedId: returnPick.selectedId,
          seatBrief: returnPick.seatBrief ?? seatBrief,
          sendBrief: returnPick.sendBrief,
          briefText: returnPick.briefText,
          briefExpanded: returnPick.briefExpanded,
        });
      }
    });

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.id = "sr-confirm-rebind-btn";
    confirmBtn.className = "btn-gold sm";
    confirmBtn.textContent = mode === "fresh_start" ? "Start fresh session" : "Change session";
    confirmBtn.addEventListener("click", async () => {
      if (writing) return;
      const mySeq = openSeq;
      writing = true;
      backBtn.disabled = true;
      confirmBtn.disabled = true;
      confirmBtn.textContent = mode === "fresh_start" ? "Starting…" : "Changing…";
      const useHandoffRpc = seatBrief !== null;
      const r = useHandoffRpc
        ? await deps.ask(
            "seat.handoff",
            buildHandoffParams({
              line: state.line,
              seat: state.seat,
              mode,
              expectInstance: state.expectInstance,
              sessionId: state.chosen?.session_id ?? null,
              sendBrief,
              briefText,
              originalBrief: seatBrief.brief,
            }),
            state.line,
          )
        : await deps.ask(
            "seat.rebind",
            buildRebindParams(
              state.line,
              state.seat,
              state.chosen?.session_id ?? "",
              state.expectInstance,
            ),
            state.line,
          );
      if (!open || mySeq !== openSeq) return;
      writing = false;
      if (!r?.ok) {
        if (r?.error?.code === "instance_changed") {
          const [stRes, listRes, nextBrief] = await Promise.all([
            deps.ask("status.get", {}, state.line),
            deps.ask("session.list", {}),
            useHandoffRpc ? fetchSeatBrief(state.line, state.seat) : Promise.resolve(null),
          ]);
          if (!open || mySeq !== openSeq) return;
          if (stRes?.ok && Array.isArray(stRes.result)) {
            for (const item of stRes.result) {
              if (
                item !== null &&
                typeof item === "object" &&
                /** @type {Record<string, unknown>} */ (item)["seat"] === state.seat
              ) {
                const rec = /** @type {Record<string, unknown>} */ (item);
                if (state.line === page.line && page.status?.objects instanceof Map) {
                  page.status.objects.set(state.seat, rec);
                }
                const snap = page.allLines instanceof Map ? page.allLines.get(state.line) : null;
                if (snap?.objects instanceof Map) snap.objects.set(state.seat, rec);
              }
            }
          }
          const nextObj = findSeatObject(state.line, state.seat);
          const nextExpect =
            nextBrief !== null
              ? nextBrief.expect_instance
              : typeof nextObj?.["instance"] === "string"
                ? nextObj["instance"]
                : null;
          const nextList = listRes?.ok
            ? normalizeSessionListResult(listRes.result)
            : { sessions: state.sessions, more: state.more };
          const editedCustomBrief = seatBrief !== null && briefText !== seatBrief.brief;
          const refreshedBriefText =
            editedCustomBrief || nextBrief === null ? briefText : nextBrief.brief;

          if (mode === "fresh_start") {
            if (nextBrief === null || !nextBrief.actions.can_fresh_start) {
              renderPickStep({
                line: returnPick.line,
                seat: returnPick.seat,
                sessions: nextList.sessions,
                more: nextList.more,
                selectedId: "",
                seatBrief: nextBrief,
                sendBrief,
                briefText: refreshedBriefText,
                briefExpanded: state.briefExpanded,
                warningText: `${state.line}:${state.seat} changed state before fresh start ran. Nothing was changed — review its current state again.`,
              });
              return;
            }
            renderConfirmStep({
              line: state.line,
              seat: state.seat,
              mode: "fresh_start",
              chosen: null,
              sessions: nextList.sessions,
              more: nextList.more,
              expectInstance: nextExpect,
              seatBrief: nextBrief,
              sendBrief,
              briefText: refreshedBriefText,
              briefExpanded: state.briefExpanded,
              returnPick,
              instanceChangedNotice: true,
            });
            return;
          }

          const updatedChosen =
            state.chosen !== null
              ? (nextList.sessions.find(
                  (s) => s.session_id === state.chosen?.session_id && s.why_not === null,
                ) ?? null)
              : null;
          if (updatedChosen === null) {
            renderPickStep({
              line: returnPick.line,
              seat: returnPick.seat,
              sessions: nextList.sessions,
              more: nextList.more,
              selectedId: "",
              seatBrief: nextBrief,
              sendBrief,
              briefText: refreshedBriefText,
              briefExpanded: state.briefExpanded,
              warningText: `${state.line}:${state.seat} or the chosen session changed before rebind ran. Nothing was changed — pick an available session again.`,
            });
            return;
          }
          renderConfirmStep({
            line: state.line,
            seat: state.seat,
            mode: "rebind",
            chosen: updatedChosen,
            sessions: nextList.sessions,
            more: nextList.more,
            expectInstance: nextExpect,
            seatBrief: nextBrief,
            sendBrief,
            briefText: refreshedBriefText,
            briefExpanded: state.briefExpanded,
            returnPick,
            instanceChangedNotice: true,
          });
          return;
        }
        if (r?.error?.code === "not_allowed") {
          const curRules =
            state.line === page.line && page.rules && typeof page.rules === "object"
              ? /** @type {Record<string, unknown>} */ (page.rules)
              : null;
          const guard = isProtectedRebindSeat(curRules, state.seat);
          const errMsg = typeof r?.error?.message === "string" ? r.error.message : "";
          if (
            guard.protected ||
            seatBrief?.actions.protected_on_page === true ||
            errMsg.includes("hand it off in a terminal") ||
            errMsg.includes("its session is changed in a terminal")
          ) {
            renderTerminalOnly(
              state.line,
              state.seat,
              guard.reason ?? "not_allowed",
              errMsg,
              undefined,
              seatBrief,
            );
            return;
          }
        }
        renderConfirmStep({
          ...state,
          errorMessage: String(r?.error?.message || r?.error?.code || "Could not change session."),
        });
        return;
      }

      const hoRes =
        /** @type {{ brief_sent?: unknown, brief_error?: { code?: unknown, message?: unknown } | null } | null | undefined} */ (
          r.result
        );
      closeRebindSeatSheet(true);
      await deps.onSeatRebound?.(state.line, state.seat);
      if (useHandoffRpc && hoRes?.brief_error !== null && hoRes?.brief_error !== undefined) {
        const bMsg =
          typeof hoRes.brief_error.message === "string" && hoRes.brief_error.message !== ""
            ? hoRes.brief_error.message
            : String(hoRes.brief_error.code ?? "brief not sent");
        deps.showReceipt(
          `${mode === "fresh_start" ? "Started fresh session" : "Changed session"} for ${state.line}:${state.seat}, but handoff brief could not be queued: ${bMsg}`,
          true,
        );
      } else if (mode === "fresh_start") {
        deps.showReceipt(
          hoRes?.brief_sent === true
            ? `Starting fresh session for ${state.line}:${state.seat} with handoff brief.`
            : `Starting fresh session for ${state.line}:${state.seat}.`,
        );
      } else {
        deps.showReceipt(
          useHandoffRpc && hoRes?.brief_sent === true
            ? `Changed session for ${state.line}:${state.seat} and queued handoff brief.`
            : `Changed session for ${state.line}:${state.seat}.`,
        );
      }
      deps.draw();
    });

    foot.append(backBtn, confirmBtn);
    sheet.replaceChildren(
      buildHeader(
        "CONFIRM SESSION CHANGE",
        mode === "fresh_start"
          ? `Start fresh session for ${state.line}:${state.seat}?`
          : `Change session for ${state.line}:${state.seat}?`,
      ),
      body,
      foot,
    );
  }

  /**
   * Opens the confirmation step to give a session back the seat it used to hold (`was_seat`, #878).
   * Refreshes `status.get`, `rules.show`, and `seat.brief` when `was_seat` refers to another seat or line.
   *
   * @param {WasSeatInfo} was
   * @param {OpenSessionItem} session
   * @param {{
   *   line: string,
   *   seat: string,
   *   sessions: OpenSessionItem[],
   *   more: number,
   *   seatBrief?: NormalizedSeatBrief | null | undefined,
   *   sendBrief?: boolean | undefined,
   *   briefText?: string | undefined,
   *   briefExpanded?: boolean | undefined,
   * }} pickState
   * @param {string} currentSelectedId
   * @param {HTMLButtonElement} btn
   */
  async function openGiveWasSeatConfirm(was, session, pickState, currentSelectedId, btn) {
    if (writing) return;
    const returnPick = {
      line: pickState.line,
      seat: pickState.seat,
      selectedId: currentSelectedId,
      seatBrief: pickState.seatBrief,
      sendBrief: pickState.sendBrief,
      briefText: pickState.briefText,
      briefExpanded: pickState.briefExpanded,
    };
    if (was.line === pickState.line && was.seat === pickState.seat) {
      const curObj = findSeatObject(was.line, was.seat);
      const curBrief = pickState.seatBrief ?? null;
      const expectInstance =
        curBrief !== null
          ? curBrief.expect_instance
          : typeof curObj?.["instance"] === "string"
            ? curObj["instance"]
            : null;
      renderConfirmStep({
        line: was.line,
        seat: was.seat,
        mode: "rebind",
        chosen: session,
        sessions: pickState.sessions,
        more: pickState.more,
        expectInstance,
        seatBrief: curBrief,
        sendBrief: pickState.sendBrief,
        briefText: pickState.briefText,
        briefExpanded: pickState.briefExpanded,
        returnPick,
      });
      return;
    }

    const mySeq = openSeq;
    writing = true;
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Checking…";
    const [stRes, rulesRes, targetBrief] = await Promise.all([
      deps.ask("status.get", {}, was.line),
      deps.ask("rules.show", { line: was.line }, was.line).catch(() => null),
      fetchSeatBrief(was.line, was.seat),
    ]);
    if (!open || mySeq !== openSeq) return;
    writing = false;
    btn.disabled = false;
    btn.textContent = prevLabel;

    const rules =
      rulesRes?.ok && rulesRes.result?.rules && typeof rulesRes.result.rules === "object"
        ? /** @type {Record<string, unknown>} */ (rulesRes.result.rules)
        : was.line === page.line && page.rules && typeof page.rules === "object"
          ? /** @type {Record<string, unknown>} */ (page.rules)
          : null;
    const guard = isProtectedRebindSeat(rules, was.seat);
    if (
      (guard.protected && guard.reason !== null) ||
      targetBrief?.actions.protected_on_page === true
    ) {
      renderTerminalOnly(
        was.line,
        was.seat,
        guard.reason ?? (targetBrief?.routing.star_hub ? "hub" : "not_allowed"),
        undefined,
        () => {
          renderPickStep({
            line: returnPick.line,
            seat: returnPick.seat,
            sessions: pickState.sessions,
            more: pickState.more,
            selectedId: returnPick.selectedId,
            seatBrief: returnPick.seatBrief,
            sendBrief: returnPick.sendBrief,
            briefText: returnPick.briefText,
            briefExpanded: returnPick.briefExpanded,
          });
        },
        targetBrief,
      );
      return;
    }

    /** @type {Record<string, unknown> | undefined} */
    let targetObj = findSeatObject(was.line, was.seat);
    if (stRes?.ok && Array.isArray(stRes.result)) {
      for (const item of stRes.result) {
        if (
          item !== null &&
          typeof item === "object" &&
          /** @type {Record<string, unknown>} */ (item)["seat"] === was.seat
        ) {
          targetObj = /** @type {Record<string, unknown>} */ (item);
          if (was.line === page.line && page.status?.objects instanceof Map) {
            page.status.objects.set(was.seat, targetObj);
          }
          const snap = page.allLines instanceof Map ? page.allLines.get(was.line) : null;
          if (snap?.objects instanceof Map) snap.objects.set(was.seat, targetObj);
        }
      }
    }
    const expectInstance =
      targetBrief !== null
        ? targetBrief.expect_instance
        : typeof targetObj?.["instance"] === "string"
          ? targetObj["instance"]
          : null;
    renderConfirmStep({
      line: was.line,
      seat: was.seat,
      mode: "rebind",
      chosen: session,
      sessions: pickState.sessions,
      more: pickState.more,
      expectInstance,
      seatBrief: targetBrief,
      sendBrief: targetBrief !== null,
      briefText: targetBrief?.brief ?? "",
      returnPick,
    });
  }

  /**
   * Builds the inline `was_seat` notice block for a session row (#878).
   * @param {OpenSessionItem} s
   * @param {{
   *   line: string,
   *   seat: string,
   *   sessions: OpenSessionItem[],
   *   more: number,
   *   seatBrief?: NormalizedSeatBrief | null | undefined,
   *   sendBrief?: boolean | undefined,
   *   briefText?: string | undefined,
   *   briefExpanded?: boolean | undefined,
   * }} pickState
   * @param {() => string} getChosenId
   * @returns {HTMLElement | null}
   */
  function buildWasSeatCallout(s, pickState, getChosenId) {
    if (s.was_seat === null) return null;
    const was = s.was_seat;
    const info = describeWasSeat(was, { canSelect: s.why_not === null });
    const box = h("div", "sr-was-seat");
    box.setAttribute("data-was-seat", info.address);
    box.setAttribute("data-was-reason", was.reason);
    box.setAttribute("data-was-held", String(was.held));
    box.append(t("p", info.summary, { className: "sr-was-summary" }));

    if (info.action?.kind === "give_seat") {
      const giveBtn = /** @type {HTMLButtonElement} */ (document.createElement("button"));
      giveBtn.type = "button";
      giveBtn.className = "btn-subtle sm sr-was-give-btn";
      giveBtn.setAttribute("data-give-was-seat", info.address);
      giveBtn.textContent = info.action.label;
      giveBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void openGiveWasSeatConfirm(was, s, pickState, getChosenId(), giveBtn);
      });
      const actionsRow = h("div", "sr-was-actions");
      actionsRow.append(giveBtn);
      box.append(actionsRow);
    } else if (info.action?.kind === "copy_join") {
      const joinText = info.action.joinText;
      box.append(t("p", info.action.guidance, { className: "sr-was-guidance" }));
      const cmdRow = h("div", "sr-was-cmd-row");
      cmdRow.append(t("code", joinText, { className: "sr-was-join-code mono" }));
      const copyBtn = /** @type {HTMLButtonElement} */ (document.createElement("button"));
      copyBtn.type = "button";
      copyBtn.className = "btn-subtle sm sr-was-copy-btn";
      copyBtn.setAttribute("data-copy-was-join", joinText);
      copyBtn.append(iconEl(document, "copy", { size: 11 }), t("span", "Copy"));
      copyBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        deps.copyText(joinText, copyBtn);
        deps.showReceipt(`Copied "${joinText}".`);
      });
      cmdRow.append(copyBtn);
      box.append(cmdRow);
    } else if (info.action?.kind === "held") {
      box.append(t("p", info.action.note, { className: "sr-was-held" }));
    }

    return box;
  }

  /**
   * Step 1: Handoff brief, declared fresh-start option, and selectable/disabled `session.list` rows.
   * @param {{
   *   line: string,
   *   seat: string,
   *   sessions: OpenSessionItem[],
   *   more: number,
   *   selectedId: string,
   *   seatBrief?: NormalizedSeatBrief | null | undefined,
   *   sendBrief?: boolean | undefined,
   *   sendBriefTouched?: boolean | undefined,
   *   briefText?: string | undefined,
   *   briefExpanded?: boolean | undefined,
   *   warningText?: string | undefined,
   * }} state
   */
  function renderPickStep(state) {
    const sheet = sheetEl();
    if (sheet === null) return;
    const seatObj = findSeatObject(state.line, state.seat);
    const info = seatDisplayInfo(seatObj, state.seat, page.localDevice);
    const seatBrief = state.seatBrief ?? null;
    const canFreshStart = seatBrief?.actions.can_fresh_start === true;
    const freshNeedsStop = seatBrief?.actions.fresh_start_needs_stop === true;
    const selectable = state.sessions.filter((s) => s.why_not === null);
    const disabledList = state.sessions.filter((s) => s.why_not !== null);

    let chosenId =
      canFreshStart && state.selectedId === FRESH_START_CHOICE
        ? FRESH_START_CHOICE
        : selectable.some((s) => s.session_id === state.selectedId)
          ? state.selectedId
          : (selectable[0]?.session_id ?? (canFreshStart ? FRESH_START_CHOICE : ""));

    let sendBriefTouched = state.sendBriefTouched === true || typeof state.sendBrief === "boolean";
    let sendBrief =
      seatBrief !== null
        ? typeof state.sendBrief === "boolean"
          ? state.sendBrief
          : chosenId === FRESH_START_CHOICE
        : false;
    let briefText =
      typeof state.briefText === "string" ? state.briefText : (seatBrief?.brief ?? "");
    let briefExpanded = state.briefExpanded === true;
    let briefValid = seatBrief === null || validateHandoffBriefDraft(briefText, sendBrief).ok;

    const body = h("div", "sf-form");
    if (state.warningText) {
      const warn = t("p", state.warningText, { className: "sf-warn" });
      warn.setAttribute("role", "alert");
      body.append(warn);
    }

    const targetBox = h("div", "sr-target-summary");
    targetBox.append(
      t("span", `Seat ${state.line}:${state.seat}`, { className: "mono sf-label" }),
      ...(info.title !== null
        ? [t("span", `Name: ${quoted(info.title)}`, { className: "sf-hint" })]
        : []),
    );
    body.append(targetBox);

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.id = "sr-review-rebind-btn";
    nextBtn.className = "btn-gold sm";
    nextBtn.textContent = "Review consequences";
    const syncNextDisabled = () => {
      nextBtn.disabled = chosenId === "" || !briefValid;
    };

    /** @type {ReturnType<typeof renderHandoffBriefSection> | null} */
    let briefUi = null;
    if (seatBrief !== null) {
      briefUi = renderHandoffBriefSection({
        seatBrief,
        allowSendToggle: true,
        initialSendBrief: sendBrief,
        initialBriefText: briefText,
        initialExpanded: briefExpanded,
        copyText: deps.copyText,
        showReceipt: deps.showReceipt,
        onDraftChange: (draft) => {
          if (draft.userToggledSend) sendBriefTouched = true;
          sendBrief = draft.sendBrief;
          briefText = draft.briefText;
          briefExpanded = draft.expanded;
          briefValid = draft.valid;
          syncNextDisabled();
        },
      });
      body.append(briefUi.el);
    }

    /** @type {HTMLElement | null} */
    let listWrap = null;
    /** @type {HTMLElement | null} */
    let freshRow = null;
    /** @type {HTMLInputElement | null} */
    let freshRadio = null;

    const syncSelectedVisuals = () => {
      if (!sendBriefTouched && briefUi !== null) {
        briefUi.setSendBrief(chosenId === FRESH_START_CHOICE);
      }
      if (freshRow !== null) {
        freshRow.classList.toggle("is-selected", chosenId === FRESH_START_CHOICE);
      }
      if (freshRadio !== null) {
        freshRadio.checked = chosenId === FRESH_START_CHOICE;
      }
      if (listWrap !== null) {
        for (const item of listWrap.querySelectorAll(".sr-session-row")) {
          const isMatch = item.getAttribute("data-session-id") === chosenId;
          item.classList.toggle("is-selected", isMatch);
          const inp = item.querySelector('input[type="radio"]');
          if (inp instanceof HTMLInputElement) inp.checked = isMatch;
        }
      }
      syncNextDisabled();
    };

    if (canFreshStart || freshNeedsStop) {
      const freshSec = h("div", "sr-fresh-sec");
      freshSec.id = "sr-fresh-start-sec";
      freshSec.append(t("p", "Declared launcher rollover:", { className: "confirm-label" }));
      if (canFreshStart) {
        const fRow = h(
          "div",
          `sr-session-row${chosenId === FRESH_START_CHOICE ? " is-selected" : ""}`,
        );
        freshRow = fRow;
        fRow.setAttribute("data-session-id", FRESH_START_CHOICE);
        const fRadio = document.createElement("input");
        freshRadio = fRadio;
        fRadio.type = "radio";
        fRadio.id = "sr-pick-fresh-start";
        fRadio.name = "sr-pick-session";
        fRadio.value = FRESH_START_CHOICE;
        fRadio.checked = chosenId === FRESH_START_CHOICE;
        fRadio.addEventListener("change", () => {
          if (fRadio.checked) {
            chosenId = FRESH_START_CHOICE;
            syncSelectedVisuals();
          }
        });
        const detail = h("div", "sr-session-detail");
        const pickLabel = /** @type {HTMLLabelElement} */ (document.createElement("label"));
        pickLabel.className = "sr-session-pick";
        pickLabel.setAttribute("for", "sr-pick-fresh-start");
        const topLine = h("div", "sr-session-top");
        topLine.append(
          iconEl(document, "layers", { size: 13 }),
          t("strong", "Start a fresh declared session", { className: "sr-session-host" }),
          t("span", "0% context", { className: "badge-muted mono" }),
        );
        pickLabel.append(
          topLine,
          t("p", "Starts a new clean session from this seat's launcher configuration.", {
            className: "sf-hint",
          }),
        );
        detail.append(pickLabel);
        fRow.append(fRadio, detail);
        freshSec.append(fRow);
      } else {
        const stopBox = h("div", "sr-fresh-stop-box");
        stopBox.append(
          t(
            "p",
            "This declared seat is currently running. Stop it first to start a fresh declared session, or choose an open session below.",
            { className: "sf-hint" },
          ),
        );
        const stopBtn = document.createElement("button");
        stopBtn.type = "button";
        stopBtn.id = "sr-stop-for-fresh-btn";
        stopBtn.className = "btn-subtle sm";
        stopBtn.textContent = "Stop current session";
        stopBtn.addEventListener("click", async () => {
          if (writing) return;
          const mySeq = openSeq;
          writing = true;
          stopBtn.disabled = true;
          stopBtn.textContent = "Stopping…";
          const stopRes = await deps.ask("seat.stop", { seat: state.seat }, state.line);
          if (!open || mySeq !== openSeq) return;
          if (!stopRes?.ok) {
            writing = false;
            stopBtn.disabled = false;
            stopBtn.textContent = "Stop current session";
            deps.showReceipt(
              String(stopRes?.error?.message || stopRes?.error?.code || "Could not stop session."),
              true,
            );
            return;
          }
          const [listRes, nextBrief] = await Promise.all([
            deps.ask("session.list", {}),
            fetchSeatBrief(state.line, state.seat),
          ]);
          if (!open || mySeq !== openSeq) return;
          writing = false;
          const nextList = listRes?.ok
            ? normalizeSessionListResult(listRes.result)
            : { sessions: state.sessions, more: state.more };
          const wasEdited = seatBrief !== null && briefText !== seatBrief.brief;
          const nextAutoSend =
            !sendBriefTouched && nextBrief?.actions.can_fresh_start ? true : sendBrief;
          renderPickStep({
            line: state.line,
            seat: state.seat,
            sessions: nextList.sessions,
            more: nextList.more,
            selectedId: nextBrief?.actions.can_fresh_start ? FRESH_START_CHOICE : chosenId,
            seatBrief: nextBrief,
            sendBrief: nextAutoSend,
            sendBriefTouched,
            briefText: wasEdited || nextBrief === null ? briefText : nextBrief.brief,
            briefExpanded,
          });
        });
        stopBox.append(stopBtn);
        freshSec.append(stopBox);
      }
      body.append(freshSec);
    }

    const listHead = h("div", "sr-list-head");
    listHead.append(
      t(
        "p",
        "Choose an open session on this computer. Some hosts only report part of their open sessions (for example, Antigravity only reports conversations whose title looks like a seat name).",
        { className: "sf-hint" },
      ),
    );
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.id = "sr-refresh-sessions-btn";
    refreshBtn.className = "btn-subtle sm";
    refreshBtn.append(iconEl(document, "restore", { size: 11 }), t("span", "Refresh"));
    refreshBtn.addEventListener("click", async () => {
      if (writing) return;
      const mySeq = openSeq;
      writing = true;
      refreshBtn.disabled = true;
      const [listRes, nextBrief] = await Promise.all([
        deps.ask("session.list", {}),
        seatBrief !== null ? fetchSeatBrief(state.line, state.seat) : Promise.resolve(null),
      ]);
      if (!open || mySeq !== openSeq) return;
      writing = false;
      const nextList = listRes?.ok
        ? normalizeSessionListResult(listRes.result)
        : { sessions: state.sessions, more: state.more };
      const wasEdited = seatBrief !== null && briefText !== seatBrief.brief;
      renderPickStep({
        line: state.line,
        seat: state.seat,
        sessions: nextList.sessions,
        more: nextList.more,
        selectedId: chosenId,
        seatBrief: nextBrief ?? seatBrief,
        sendBrief,
        sendBriefTouched,
        briefText: wasEdited || nextBrief === null ? briefText : nextBrief.brief,
        briefExpanded,
      });
    });
    listHead.append(refreshBtn);
    body.append(listHead);

    if (state.more > 0) {
      body.append(
        t(
          "p",
          `${state.more} more open ${state.more === 1 ? "session is" : "sessions are"} not shown (at most 200 are listed).`,
          { className: "sf-hint" },
        ),
      );
    }

    const currentPickState = () => ({
      line: state.line,
      seat: state.seat,
      sessions: state.sessions,
      more: state.more,
      seatBrief,
      sendBrief,
      briefText,
      briefExpanded,
    });

    if (selectable.length === 0) {
      body.append(
        t(
          "p",
          state.sessions.length === 0
            ? "No open sessions are currently reported on this computer."
            : "No unassigned open sessions are available to take this seat right now.",
          { className: "sf-warn" },
        ),
      );
    } else {
      const wrap = h("div", "sr-session-list");
      listWrap = wrap;
      wrap.setAttribute("role", "radiogroup");
      wrap.setAttribute("aria-label", "Available open sessions");
      for (let idx = 0; idx < selectable.length; idx++) {
        const s = selectable[idx];
        if (s === undefined) continue;
        const row = h("div", `sr-session-row${s.session_id === chosenId ? " is-selected" : ""}`);
        row.setAttribute("data-session-id", s.session_id);
        const radioId = `sr-pick-session-${idx}`;
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.id = radioId;
        radio.name = "sr-pick-session";
        radio.value = s.session_id;
        radio.checked = s.session_id === chosenId;
        radio.addEventListener("change", () => {
          if (radio.checked) {
            chosenId = s.session_id;
            syncSelectedVisuals();
          }
        });
        const detail = h("div", "sr-session-detail");
        const pickLabel = /** @type {HTMLLabelElement} */ (document.createElement("label"));
        pickLabel.className = "sr-session-pick";
        pickLabel.setAttribute("for", radioId);
        const topLine = h("div", "sr-session-top");
        const stateBadge = s.busy === true ? "busy" : s.busy === false ? "idle" : "open";
        topLine.append(
          iconEl(document, hostIconName(s.host), { size: 13 }),
          t("strong", s.host, { className: "sr-session-host" }),
          t("span", s.session_id, { className: "mono sr-session-id" }),
          t("span", stateBadge, {
            className: `badge-muted mono${s.busy === true ? " is-busy" : ""}`,
          }),
          ...(s.was_seat !== null
            ? [
                t("span", `was ${s.was_seat.line}:${s.was_seat.seat}`, {
                  className: "badge-muted mono sr-was-badge",
                }),
              ]
            : []),
        );
        pickLabel.append(topLine);
        if (s.session_name !== null && s.session_name !== "") {
          pickLabel.append(t("p", quoted(s.session_name), { className: "sr-session-quoted mono" }));
        }
        const metaParts = [];
        if (s.account_label !== null && s.account_label.trim() !== "") {
          metaParts.push(`account ${quoted(s.account_label)}`);
        }
        if (s.cwd !== null && s.cwd.trim() !== "") {
          metaParts.push(s.cwd);
        }
        if (metaParts.length > 0) {
          pickLabel.append(t("p", metaParts.join(" · "), { className: "sf-hint mono" }));
        }
        detail.append(pickLabel);
        const wasBox = buildWasSeatCallout(s, currentPickState(), () => chosenId);
        if (wasBox !== null) detail.append(wasBox);
        row.append(radio, detail);
        wrap.append(row);
      }
      body.append(wrap);
    }

    if (disabledList.length > 0) {
      const disSec = h("div", "sr-disabled-sec");
      disSec.append(
        t("p", "Open sessions that cannot be selected:", { className: "confirm-label" }),
      );
      const disList = h("div", "sr-session-list is-disabled");
      for (const s of disabledList) {
        const row = h("div", "sr-session-row is-disabled");
        row.setAttribute("aria-disabled", "true");
        row.setAttribute("data-disabled-session-id", s.session_id);
        const detail = h("div", "sr-session-detail");
        const topLine = h("div", "sr-session-top");
        topLine.append(
          iconEl(document, hostIconName(s.host), { size: 13 }),
          t("strong", s.host, { className: "sr-session-host" }),
          t("span", s.session_id, { className: "mono sr-session-id" }),
          ...(s.was_seat !== null
            ? [
                t("span", `was ${s.was_seat.line}:${s.was_seat.seat}`, {
                  className: "badge-muted mono sr-was-badge",
                }),
              ]
            : []),
        );
        detail.append(topLine);
        if (s.session_name !== null && s.session_name !== "") {
          detail.append(t("p", quoted(s.session_name), { className: "sr-session-quoted mono" }));
        }
        const wasBox = buildWasSeatCallout(s, currentPickState(), () => chosenId);
        if (wasBox !== null) detail.append(wasBox);
        detail.append(
          t("p", describeDisabledSessionReason(s, state.line, state.seat), {
            className: "sr-disabled-reason",
          }),
        );
        row.append(detail);
        disList.append(row);
      }
      disSec.append(disList);
      body.append(disSec);
    }

    syncNextDisabled();

    nextBtn.addEventListener("click", () => {
      if (!briefValid) return;
      const curObj = findSeatObject(state.line, state.seat);
      const expectInstance =
        seatBrief !== null
          ? seatBrief.expect_instance
          : typeof curObj?.["instance"] === "string"
            ? curObj["instance"]
            : null;
      if (chosenId === FRESH_START_CHOICE && canFreshStart) {
        renderConfirmStep({
          line: state.line,
          seat: state.seat,
          mode: "fresh_start",
          chosen: null,
          sessions: state.sessions,
          more: state.more,
          expectInstance,
          seatBrief,
          sendBrief,
          briefText,
          briefExpanded,
        });
        return;
      }
      const picked = selectable.find((s) => s.session_id === chosenId);
      if (picked === undefined) return;
      renderConfirmStep({
        line: state.line,
        seat: state.seat,
        mode: "rebind",
        chosen: picked,
        sessions: state.sessions,
        more: state.more,
        expectInstance,
        seatBrief,
        sendBrief,
        briefText,
        briefExpanded,
      });
    });

    const foot = h("div", "prop-foot");
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => closeRebindSeatSheet());
    foot.append(cancelBtn, nextBtn);

    sheet.replaceChildren(
      buildHeader(
        "CHANGE SESSION",
        `Change session for ${visible(state.line)}:${visible(state.seat)}`,
      ),
      body,
      foot,
    );
  }

  /**
   * Opens the `"Change session"` sheet for `(seat, line)`.
   * @param {string} seat
   * @param {string} line
   */
  async function openRebindSeatSheet(seat, line) {
    const targetLine = line || page.line || "default";
    const sheet = sheetEl();
    const backdrop = backdropEl();
    if (sheet === null || backdrop === null) return;
    const mySeq = ++openSeq;
    lastFocus = deps.captureFocusTarget();
    open = true;
    writing = false;
    sheet.replaceChildren(
      buildHeader("CHANGE SESSION", `Change session for ${targetLine}:${seat}`),
      t("p", "Loading open sessions on this computer…", { className: "sf-note" }),
    );
    showOverlaySurface(sheet, backdrop);

    const [listRes, rulesRes, seatBrief] = await Promise.all([
      deps.ask("session.list", {}),
      deps.ask("rules.show", { line: targetLine }, targetLine).catch(() => null),
      fetchSeatBrief(targetLine, seat),
    ]);
    if (!open || mySeq !== openSeq) return;

    const rules =
      rulesRes?.ok && rulesRes.result?.rules && typeof rulesRes.result.rules === "object"
        ? /** @type {Record<string, unknown>} */ (rulesRes.result.rules)
        : targetLine === page.line && page.rules && typeof page.rules === "object"
          ? /** @type {Record<string, unknown>} */ (page.rules)
          : null;
    const guard = isProtectedRebindSeat(rules, seat);
    if (
      (guard.protected && guard.reason !== null) ||
      seatBrief?.actions.protected_on_page === true
    ) {
      renderTerminalOnly(
        targetLine,
        seat,
        guard.reason ?? (seatBrief?.routing.star_hub ? "hub" : "not_allowed"),
        undefined,
        undefined,
        seatBrief,
      );
      return;
    }

    if (!listRes?.ok) {
      if (listRes?.error?.code === "unknown_op" || listRes?.error?.code === "not_listed") {
        page.sessionListSupported = false;
        deps.draw();
        renderUnavailable(
          "Restart batolin required",
          "This running batolin process is from an older version without session.list. Run batolin start in a terminal to restart batolin and change a seat's session from the page.",
        );
        return;
      }
      renderUnavailable(
        "Cannot list open sessions",
        String(listRes?.error?.message || listRes?.error?.code || "Could not load open sessions."),
      );
      return;
    }

    page.sessionListSupported = true;
    const parsed = normalizeSessionListResult(listRes.result);
    renderPickStep({
      line: targetLine,
      seat,
      sessions: parsed.sessions,
      more: parsed.more,
      selectedId: "",
      seatBrief,
    });
  }

  return {
    probeSupport,
    openRebindSeatSheet,
    closeRebindSeatSheet,
    isRebindSeatOpen,
    isRebindSeatWriting,
  };
}
