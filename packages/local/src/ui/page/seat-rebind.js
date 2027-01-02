// Changing a seat's session from the page (spec §4.13/§4.14, decision 0057, #736).
// Pure DOM nodes only; 100% CSP safe.
// External names (session, account, seat title) use `quoted` from `text.js` on indented lines.

import { isProtectedRebindSeat, seatDisplayInfo } from "./graph.js";
import { getLanguage, ours } from "./i18n.js";
import { hostIconName, iconEl } from "./icons.js";
import { hideOverlaySurface, showOverlaySurface } from "./motion.js";
import { quoteShellWord } from "./seat-form.js";
import { quoted, textElement, visible } from "./text.js";
import { t as say } from "./words-seat.js";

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

const SEAT_NAME_RE = /^[a-z0-9_-]{1,64}$/;

/**
 * @typedef {"left" | "unregistered" | "rebound" | "superseded"} WasSeatReason
 *
 * @typedef {{
 *   line: string,
 *   seat: string,
 *   reason: WasSeatReason,
 *   at: string | null,
 *   held: boolean,
 *   waiting: number | null,
 * }} WasSeatInfo
 *
 * @typedef {{
 *   host: string,
 *   session_id: string,
 *   session_name: string | null,
 *   account_label: string | null,
 *   cwd: string | null,
 *   busy: boolean | null,
 *   seat: { line: string, seat: string } | null,
 *   why_not: "is_seat" | "started_by_batolin" | "host_off" | null,
 *   was_seat: WasSeatInfo | null,
 * }} OpenSessionItem
 */

/**
 * Builds the exact 4-key `seat.rebind` payload allowed from the page (`rebindParams` in `seats.ts`).
 * @param {string} line
 * @param {string} seat
 * @param {string} sessionId
 * @param {string | null} expectInstance
 * @returns {{ line: string, seat: string, session_id: string, expect_instance: string | null }}
 */
export function buildRebindParams(line, seat, sessionId, expectInstance) {
  return {
    line,
    seat,
    session_id: sessionId,
    expect_instance: typeof expectInstance === "string" ? expectInstance : null,
  };
}

/**
 * Builds the copyable terminal `batolin seat rebind` command for hub / manager seats (0057 §7).
 * @param {string} line
 * @param {string} seat
 * @param {string} [sessionIdPlaceholder]
 * @returns {string}
 */
export function buildTerminalRebindCommand(line, seat, sessionIdPlaceholder = "SESSION_ID") {
  const cleanLine = line.trim() || "default";
  return [
    "batolin seat rebind",
    quoteShellWord(seat.trim() || "SEAT"),
    quoteShellWord(sessionIdPlaceholder),
    "--line",
    quoteShellWord(cleanLine),
  ].join(" ");
}

/**
 * Explains why an open session in `session.list` cannot be chosen (`why_not !== null`).
 * @param {{
 *   host: string,
 *   seat: { line: string, seat: string } | null,
 *   why_not: "is_seat" | "started_by_batolin" | "host_off" | null,
 *   session_id?: string | undefined,
 *   session_name?: string | null | undefined,
 *   account_label?: string | null | undefined,
 *   cwd?: string | null | undefined,
 *   busy?: boolean | null | undefined,
 *   was_seat?: WasSeatInfo | null | undefined,
 * }} session
 * @param {string} targetLine
 * @param {string} targetSeat
 * @returns {string}
 */
export function describeDisabledSessionReason(session, targetLine, targetSeat) {
  if (session.why_not === "is_seat") {
    const heldLine = session.seat?.line ?? "";
    const heldSeat = session.seat?.seat ?? "";
    if (heldLine === targetLine && heldSeat === targetSeat) {
      return say("rebind.disabledAlreadyThisSeat", { line: targetLine, seat: targetSeat });
    }
    if (heldLine !== "" && heldSeat !== "") {
      return say("rebind.disabledAlreadyOtherSeat", { line: heldLine, seat: heldSeat });
    }
    return say("rebind.disabledHoldingOther");
  }
  if (session.why_not === "started_by_batolin") {
    return say("rebind.disabledStartedByBatolin");
  }
  if (session.why_not === "host_off") {
    return say("rebind.disabledHostOff", { host: session.host });
  }
  return String(session.why_not ?? say("rebind.disabledGeneric"));
}

/**
 * Describes the consequences of changing a seat's session before confirming (0057 §7, spec §4.13).
 * External names are isolated into `quotedName` so they render on their own indented lines (#697).
 * @param {string} line
 * @param {string} seat
 * @param {Record<string, unknown> | null | undefined} seatObj
 * @returns {{ text: string, quotedName?: string }[]}
 */
export function describeSeatRebindConsequences(line, seat, seatObj) {
  /** @type {{ text: string, quotedName?: string }[]} */
  const items = [];
  const hasInstance =
    seatObj !== null &&
    seatObj !== undefined &&
    seatObj["instance"] !== null &&
    seatObj["instance"] !== undefined;
  const launcherCode = /** @type {{ code?: unknown } | null | undefined} */ (seatObj?.["launcher"])
    ?.code;
  const isDeclaredLauncher =
    launcherCode !== undefined &&
    launcherCode !== null &&
    launcherCode !== "not_declared" &&
    launcherCode !== "not_ours";
  const knownStartedByBatolin =
    hasInstance && (seatObj?.["open"] != null || Boolean(isDeclaredLauncher));
  const knownOpenedByPerson =
    hasInstance && (launcherCode === "not_ours" || launcherCode === "not_declared");
  const rawPrevName =
    typeof seatObj?.["session_name"] === "string" ? seatObj["session_name"].trim() : "";

  if (knownStartedByBatolin) {
    items.push({
      text: say("rebind.consStartedByBatolin"),
      ...(rawPrevName !== "" ? { quotedName: quoted(rawPrevName) } : {}),
    });
  } else if (knownOpenedByPerson) {
    items.push({
      text: say("rebind.consOpenedByPerson", { line, seat }),
      ...(rawPrevName !== "" ? { quotedName: quoted(rawPrevName) } : {}),
    });
  } else if (hasInstance) {
    items.push({
      text: say("rebind.consHasInstance"),
      ...(rawPrevName !== "" ? { quotedName: quoted(rawPrevName) } : {}),
    });
  } else if (isDeclaredLauncher) {
    items.push({
      text: say("rebind.consNoRunningDeclared", { line, seat }),
    });
  } else {
    items.push({
      text: say("rebind.consNoActive", { line, seat }),
    });
  }

  items.push({
    text: say("rebind.consUnchanged"),
  });

  const unconfirmed = Number(seatObj?.["unconfirmed"] ?? 0);
  items.push({
    text:
      unconfirmed > 0
        ? say("rebind.consUnconfirmedWithCount", { count: unconfirmed })
        : say("rebind.consUnconfirmed"),
  });

  return items;
}

/**
 * Normalizes optional `was_seat` from a `session.list` entry (§4.14, #866, #878).
 * Returns `null` when missing (older local process) or invalid so nothing is marked.
 * @param {unknown} raw
 * @returns {WasSeatInfo | null}
 */
export function normalizeWasSeat(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const w = /** @type {Record<string, unknown>} */ (raw);
  const line = typeof w["line"] === "string" ? w["line"] : "";
  const seat = typeof w["seat"] === "string" ? w["seat"] : "";
  const reason = w["reason"];
  if (!SEAT_NAME_RE.test(line) || !SEAT_NAME_RE.test(seat)) return null;
  if (
    reason !== "left" &&
    reason !== "unregistered" &&
    reason !== "rebound" &&
    reason !== "superseded"
  ) {
    return null;
  }
  const rawAt = w["at"];
  const at =
    typeof rawAt === "string" && rawAt !== "" && !Number.isNaN(Date.parse(rawAt)) ? rawAt : null;
  const rawWaiting = w["waiting"];
  const waiting =
    typeof rawWaiting === "number" && Number.isFinite(rawWaiting) && rawWaiting >= 0
      ? Math.floor(rawWaiting)
      : null;
  return {
    line,
    seat,
    reason,
    at,
    held: w["held"] === true,
    waiting,
  };
}

/**
 * Formats an ISO-8601 timestamp from `was_seat.at` as a short calendar day (`"26 Dec"`), or `null`.
 * @param {string | null} at
 * @returns {string | null}
 */
export function formatWasSeatDay(at) {
  if (typeof at !== "string" || at === "") return null;
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return null;
  return new Intl.DateTimeFormat(getLanguage() === "zh" ? "zh-CN" : "en-GB", {
    day: "numeric",
    month: "short",
  }).format(new Date(ms));
}

/**
 * Builds the plain-language explanation and action guidance for a session named like a seat
 * that is one no longer (`was_seat`, #878).
 *
 * @param {WasSeatInfo} was
 * @param {{ canSelect?: boolean | undefined }} [opts]
 * @returns {{
 *   address: string,
 *   summary: string,
 *   action:
 *     | { kind: "give_seat", line: string, seat: string, label: string }
 *     | { kind: "copy_join", joinText: string, guidance: string }
 *     | { kind: "held", note: string }
 *     | null,
 * }}
 */
export function describeWasSeat(was, opts) {
  const addr = `${was.line}:${was.seat}`;
  const day = formatWasSeatDay(was.at);
  const canSelect = opts?.canSelect !== false;

  const whyClause =
    was.reason === "left"
      ? day !== null
        ? say("rebind.wasLeftOn", { day })
        : say("rebind.wasLeft")
      : was.reason === "unregistered"
        ? day !== null
          ? say("rebind.wasRemovedOn", { day })
          : say("rebind.wasRemoved")
        : was.reason === "rebound"
          ? day !== null
            ? say("rebind.wasReboundOn", { day })
            : say("rebind.wasRebound")
          : day !== null
            ? say("rebind.wasSupersededOn", { day })
            : say("rebind.wasSuperseded");

  if (was.held) {
    return {
      address: addr,
      summary: say("rebind.wasSeatSummary", {
        line: was.line,
        seat: was.seat,
        why: ours(whyClause),
      }),
      action: {
        kind: "held",
        note: say("rebind.wasSeatHeldNote", { line: was.line, seat: was.seat }),
      },
    };
  }

  if (was.reason === "unregistered") {
    return {
      address: addr,
      summary: say("rebind.wasSeatSummary", {
        line: was.line,
        seat: was.seat,
        why: ours(whyClause),
      }),
      action: {
        kind: "copy_join",
        joinText: `join ${addr}`,
        guidance: say("rebind.wasSeatRecreateGuidance"),
      },
    };
  }

  return {
    address: addr,
    summary:
      was.waiting !== null && was.waiting > 0
        ? say("rebind.wasSeatFreeWaiting", {
            line: was.line,
            seat: was.seat,
            why: ours(whyClause),
            count: was.waiting,
          })
        : say("rebind.wasSeatFreeSummary", {
            line: was.line,
            seat: was.seat,
            why: ours(whyClause),
          }),
    action: canSelect
      ? {
          kind: "give_seat",
          line: was.line,
          seat: was.seat,
          label: say("rebind.wasSeatGiveBtn", { line: was.line, seat: was.seat }),
        }
      : null,
  };
}

/**
 * Normalizes a `session.list` response payload.
 * @param {unknown} raw
 * @returns {{ sessions: OpenSessionItem[], more: number }}
 */
export function normalizeSessionListResult(raw) {
  const rec = /** @type {{ sessions?: unknown, more?: unknown } | null | undefined} */ (raw);
  const list = Array.isArray(rec?.sessions) ? rec.sessions : [];
  /** @type {OpenSessionItem[]} */
  const sessions = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const s = /** @type {Record<string, unknown>} */ (item);
    const host = typeof s["host"] === "string" ? s["host"] : "";
    const sessionId = typeof s["session_id"] === "string" ? s["session_id"] : "";
    if (host === "" || sessionId === "") continue;
    const rawSeat = /** @type {{ line?: unknown, seat?: unknown } | null | undefined} */ (
      s["seat"]
    );
    const why = s["why_not"];
    const seat =
      rawSeat !== null &&
      rawSeat !== undefined &&
      typeof rawSeat.line === "string" &&
      typeof rawSeat.seat === "string"
        ? { line: rawSeat.line, seat: rawSeat.seat }
        : null;
    sessions.push({
      host,
      session_id: sessionId,
      session_name: typeof s["session_name"] === "string" ? s["session_name"] : null,
      account_label: typeof s["account_label"] === "string" ? s["account_label"] : null,
      cwd: typeof s["cwd"] === "string" ? s["cwd"] : null,
      busy: typeof s["busy"] === "boolean" ? s["busy"] : null,
      seat,
      why_not: why === "is_seat" || why === "started_by_batolin" || why === "host_off" ? why : null,
      was_seat: seat === null ? normalizeWasSeat(s["was_seat"]) : null,
    });
  }
  const more = typeof rec?.more === "number" && rec.more > 0 ? Math.floor(rec.more) : 0;
  return { sessions, more };
}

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

  /** @param {string} eyebrow @param {string} heading */
  function buildHeader(eyebrow, heading) {
    const head = h("div", "prop-head");
    const left = h("div", "prop-head-left");
    left.append(t("p", eyebrow, { className: "eyebrow" }), t("h2", heading));
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ic-btn";
    closeBtn.title = say("rebind.closeEsc");
    closeBtn.setAttribute("aria-label", say("rebind.close"));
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
   */
  function renderTerminalOnly(line, seat, reason, detailMessage, onBack) {
    const sheet = sheetEl();
    if (sheet === null) return;
    const body = h("div", "sf-confirm");
    const why =
      reason === "hub"
        ? say("rebind.terminalOnlyHub", { line, seat })
        : reason === "manage"
          ? say("rebind.terminalOnlyManage", { line, seat })
          : detailMessage || say("rebind.terminalOnlyOther", { line, seat });
    body.append(t("p", why, { className: "sf-warn" }));
    const cmd = buildTerminalRebindCommand(line, seat);
    const termBox = h("div", "sf-term-box");
    termBox.append(
      t("p", say("rebind.terminalHint"), {
        className: "sf-label",
      }),
      t("pre", cmd, { className: "sf-term-cmd mono" }),
      t("p", say("rebind.replaceSessionId"), { className: "sf-hint" }),
    );
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.id = "sr-copy-terminal-cmd-btn";
    copyBtn.className = "btn-subtle sm";
    copyBtn.append(iconEl(document, "copy", { size: 11 }), t("span", say("rebind.copyCommand")));
    copyBtn.addEventListener("click", () => deps.copyText(cmd, copyBtn));
    termBox.append(copyBtn);
    body.append(termBox);

    const foot = h("div", "prop-foot");
    if (typeof onBack === "function") {
      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "btn-subtle sm";
      backBtn.textContent = say("rebind.back");
      backBtn.addEventListener("click", () => {
        if (!writing) onBack();
      });
      foot.append(backBtn);
    }
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn-subtle sm";
    closeBtn.textContent = say("rebind.close");
    closeBtn.addEventListener("click", () => closeRebindSeatSheet());
    foot.append(closeBtn);

    sheet.replaceChildren(
      buildHeader(say("rebind.eyebrow"), say("rebind.titleForSeat", { line, seat })),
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
    closeBtn.textContent = say("rebind.close");
    closeBtn.addEventListener("click", () => closeRebindSeatSheet());
    foot.append(closeBtn);
    sheet.replaceChildren(buildHeader(say("rebind.eyebrow"), heading), body, foot);
  }

  /**
   * Step 2: Consequence confirmation before `seat.rebind` (0057 §2 & §7).
   * @param {{
   *   line: string,
   *   seat: string,
   *   chosen: OpenSessionItem,
   *   sessions: OpenSessionItem[],
   *   more: number,
   *   expectInstance: string | null,
   *   returnPick?: { line: string, seat: string, selectedId: string } | undefined,
   *   instanceChangedNotice?: boolean | undefined,
   *   errorMessage?: string | null | undefined,
   * }} state
   */
  function renderConfirmStep(state) {
    const sheet = sheetEl();
    if (sheet === null) return;
    const seatObj = findSeatObject(state.line, state.seat);
    const info = seatDisplayInfo(seatObj, state.seat, page.localDevice);
    const body = h("div", "sf-confirm");

    if (state.instanceChangedNotice) {
      const warn = t("p", say("rebind.raceChangedReview", { line: state.line, seat: state.seat }), {
        className: "sf-warn",
      });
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
      t("p", say("rebind.confirmSeatLabel"), { className: "confirm-label" }),
      t("p", `${state.line}:${state.seat}`, { className: "confirm-quoted-name mono" }),
    );
    if (info.title !== null) {
      body.append(
        t("p", say("rebind.confirmCurrentName"), { className: "sf-hint" }),
        t("p", quoted(info.title), { className: "confirm-quoted-name mono" }),
      );
    }

    body.append(t("p", say("rebind.confirmNewSession"), { className: "confirm-label" }));
    const sessSummary = [
      state.chosen.host,
      state.chosen.session_id,
      state.chosen.busy === true
        ? say("rebind.stateBusy")
        : state.chosen.busy === false
          ? say("rebind.stateIdle")
          : null,
      state.chosen.cwd,
    ]
      .filter((x) => x !== null && x !== "")
      .join(" · ");
    body.append(t("p", sessSummary, { className: "confirm-quoted-name mono" }));
    if (state.chosen.session_name !== null && state.chosen.session_name !== "") {
      body.append(
        t("p", say("rebind.confirmSessionTitle", { title: quoted(state.chosen.session_name) }), {
          className: "confirm-quoted-name mono",
        }),
      );
    }
    if (state.chosen.account_label !== null && state.chosen.account_label.trim() !== "") {
      body.append(
        t("p", say("rebind.confirmAccount", { account: quoted(state.chosen.account_label) }), {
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

    body.append(t("p", say("rebind.confirmWhatHappens"), { className: "confirm-label" }));
    const list = h("ul", "confirm-impact-list");
    for (const item of describeSeatRebindConsequences(state.line, state.seat, seatObj)) {
      const li = h("li", "confirm-impact-item");
      li.append(t("span", item.text));
      if (item.quotedName !== undefined) {
        li.append(t("p", item.quotedName, { className: "confirm-quoted-name mono" }));
      }
      list.append(li);
    }
    body.append(list);

    const returnPick = state.returnPick ?? {
      line: state.line,
      seat: state.seat,
      selectedId: state.chosen.session_id,
    };

    const foot = h("div", "prop-foot");
    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "btn-subtle sm";
    backBtn.textContent = say("rebind.back");
    backBtn.addEventListener("click", () => {
      if (!writing) {
        renderPickStep({
          line: returnPick.line,
          seat: returnPick.seat,
          sessions: state.sessions,
          more: state.more,
          selectedId: returnPick.selectedId,
        });
      }
    });

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.id = "sr-confirm-rebind-btn";
    confirmBtn.className = "btn-gold sm";
    confirmBtn.textContent = say("rebind.confirmBtn");
    confirmBtn.addEventListener("click", async () => {
      if (writing) return;
      const mySeq = openSeq;
      writing = true;
      backBtn.disabled = true;
      confirmBtn.disabled = true;
      confirmBtn.textContent = say("rebind.changing");
      const params = buildRebindParams(
        state.line,
        state.seat,
        state.chosen.session_id,
        state.expectInstance,
      );
      const r = await deps.ask("seat.rebind", params, state.line);
      if (!open || mySeq !== openSeq) return;
      writing = false;
      if (!r?.ok) {
        if (r?.error?.code === "instance_changed") {
          const [stRes, listRes] = await Promise.all([
            deps.ask("status.get", {}, state.line),
            deps.ask("session.list", {}),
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
          const nextExpect = typeof nextObj?.["instance"] === "string" ? nextObj["instance"] : null;
          const nextList = listRes?.ok
            ? normalizeSessionListResult(listRes.result)
            : { sessions: state.sessions, more: state.more };
          const updatedChosen =
            nextList.sessions.find(
              (s) => s.session_id === state.chosen.session_id && s.why_not === null,
            ) ?? null;
          if (updatedChosen === null) {
            renderPickStep({
              line: returnPick.line,
              seat: returnPick.seat,
              sessions: nextList.sessions,
              more: nextList.more,
              selectedId: "",
              warningText: say("rebind.raceChangedPick", { line: state.line, seat: state.seat }),
            });
            return;
          }
          renderConfirmStep({
            line: state.line,
            seat: state.seat,
            chosen: updatedChosen,
            sessions: nextList.sessions,
            more: nextList.more,
            expectInstance: nextExpect,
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
          if (guard.protected || errMsg.includes("its session is changed in a terminal")) {
            renderTerminalOnly(state.line, state.seat, guard.reason ?? "not_allowed", errMsg);
            return;
          }
        }
        renderConfirmStep({
          ...state,
          errorMessage: String(r?.error?.message || r?.error?.code || say("rebind.couldNotChange")),
        });
        return;
      }
      closeRebindSeatSheet(true);
      await deps.onSeatRebound?.(state.line, state.seat);
      deps.showReceipt(say("rebind.changedReceipt", { line: state.line, seat: state.seat }));
      deps.draw();
    });

    foot.append(backBtn, confirmBtn);
    sheet.replaceChildren(
      buildHeader(
        say("rebind.confirmEyebrow"),
        say("rebind.confirmTitle", { line: state.line, seat: state.seat }),
      ),
      body,
      foot,
    );
  }

  /**
   * Opens the confirmation step to give a session back the seat it used to hold (`was_seat`, #878).
   * Refreshes `status.get` and `rules.show` when `was_seat` refers to another seat or line so
   * hub/manager guards and `expect_instance` remain exact.
   *
   * @param {WasSeatInfo} was
   * @param {OpenSessionItem} session
   * @param {{
   *   line: string,
   *   seat: string,
   *   sessions: OpenSessionItem[],
   *   more: number,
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
    };
    if (was.line === pickState.line && was.seat === pickState.seat) {
      const curObj = findSeatObject(was.line, was.seat);
      const expectInstance = typeof curObj?.["instance"] === "string" ? curObj["instance"] : null;
      renderConfirmStep({
        line: was.line,
        seat: was.seat,
        chosen: session,
        sessions: pickState.sessions,
        more: pickState.more,
        expectInstance,
        returnPick,
      });
      return;
    }

    const mySeq = openSeq;
    writing = true;
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = say("rebind.checking");
    const [stRes, rulesRes] = await Promise.all([
      deps.ask("status.get", {}, was.line),
      deps.ask("rules.show", { line: was.line }, was.line).catch(() => null),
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
    if (guard.protected && guard.reason !== null) {
      renderTerminalOnly(was.line, was.seat, guard.reason, undefined, () => {
        renderPickStep({
          line: returnPick.line,
          seat: returnPick.seat,
          sessions: pickState.sessions,
          more: pickState.more,
          selectedId: returnPick.selectedId,
        });
      });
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
      typeof targetObj?.["instance"] === "string" ? targetObj["instance"] : null;
    renderConfirmStep({
      line: was.line,
      seat: was.seat,
      chosen: session,
      sessions: pickState.sessions,
      more: pickState.more,
      expectInstance,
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
      copyBtn.append(iconEl(document, "copy", { size: 11 }), t("span", say("rebind.copy")));
      copyBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        deps.copyText(joinText, copyBtn);
        deps.showReceipt(say("rebind.copiedText", { text: joinText }));
      });
      cmdRow.append(copyBtn);
      box.append(cmdRow);
    } else if (info.action?.kind === "held") {
      box.append(t("p", info.action.note, { className: "sr-was-held" }));
    }

    return box;
  }

  /**
   * Step 1: Selectable & disabled sessions from `session.list`.
   * @param {{
   *   line: string,
   *   seat: string,
   *   sessions: OpenSessionItem[],
   *   more: number,
   *   selectedId: string,
   *   warningText?: string | undefined,
   * }} state
   */
  function renderPickStep(state) {
    const sheet = sheetEl();
    if (sheet === null) return;
    const seatObj = findSeatObject(state.line, state.seat);
    const info = seatDisplayInfo(seatObj, state.seat, page.localDevice);
    const selectable = state.sessions.filter((s) => s.why_not === null);
    const disabledList = state.sessions.filter((s) => s.why_not !== null);
    let chosenId = selectable.some((s) => s.session_id === state.selectedId)
      ? state.selectedId
      : (selectable[0]?.session_id ?? "");

    const body = h("div", "sf-form");
    if (state.warningText) {
      const warn = t("p", state.warningText, { className: "sf-warn" });
      warn.setAttribute("role", "alert");
      body.append(warn);
    }

    const targetBox = h("div", "sr-target-summary");
    targetBox.append(
      t("span", say("rebind.targetSeatLabel", { line: state.line, seat: state.seat }), {
        className: "mono sf-label",
      }),
      ...(info.title !== null
        ? [
            t("span", say("rebind.targetNameLabel", { title: quoted(info.title) }), {
              className: "sf-hint",
            }),
          ]
        : []),
    );
    body.append(targetBox);

    // Spec §4.14 `session.list`: explicitly state that some hosts only report part of their open sessions.
    body.append(t("p", say("rebind.pickHint"), { className: "sf-hint" }));
    if (state.more > 0) {
      body.append(
        t("p", say("rebind.moreNotShown", { count: state.more }), { className: "sf-hint" }),
      );
    }

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.id = "sr-review-rebind-btn";
    nextBtn.className = "btn-gold sm";
    nextBtn.textContent = say("rebind.reviewConsequences");
    nextBtn.disabled = chosenId === "";

    if (selectable.length === 0) {
      body.append(
        t(
          "p",
          state.sessions.length === 0
            ? say("rebind.noOpenSessions")
            : say("rebind.noUnassignedSessions"),
          { className: "sf-warn" },
        ),
      );
    } else {
      const listWrap = h("div", "sr-session-list");
      listWrap.setAttribute("role", "radiogroup");
      listWrap.setAttribute("aria-label", say("rebind.availableSessionsAria"));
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
        const selectThisRow = () => {
          radio.checked = true;
          chosenId = s.session_id;
          nextBtn.disabled = false;
          for (const item of listWrap.querySelectorAll(".sr-session-row")) {
            item.classList.toggle("is-selected", item.getAttribute("data-session-id") === chosenId);
          }
        };
        radio.addEventListener("change", () => {
          if (radio.checked) selectThisRow();
        });
        const detail = h("div", "sr-session-detail");
        const pickLabel = /** @type {HTMLLabelElement} */ (document.createElement("label"));
        pickLabel.className = "sr-session-pick";
        pickLabel.setAttribute("for", radioId);
        const topLine = h("div", "sr-session-top");
        const stateBadge =
          s.busy === true
            ? say("rebind.stateBusy")
            : s.busy === false
              ? say("rebind.stateIdle")
              : say("rebind.stateOpen");
        topLine.append(
          iconEl(document, hostIconName(s.host), { size: 13 }),
          t("strong", s.host, { className: "sr-session-host" }),
          t("span", s.session_id, { className: "mono sr-session-id" }),
          t("span", stateBadge, {
            className: `badge-muted mono${s.busy === true ? " is-busy" : ""}`,
          }),
          ...(s.was_seat !== null
            ? [
                t(
                  "span",
                  say("rebind.wasBadge", { line: s.was_seat.line, seat: s.was_seat.seat }),
                  {
                    className: "badge-muted mono sr-was-badge",
                  },
                ),
              ]
            : []),
        );
        pickLabel.append(topLine);
        if (s.session_name !== null && s.session_name !== "") {
          pickLabel.append(t("p", quoted(s.session_name), { className: "sr-session-quoted mono" }));
        }
        const metaParts = [];
        if (s.account_label !== null && s.account_label.trim() !== "") {
          metaParts.push(say("rebind.accountMeta", { label: quoted(s.account_label) }));
        }
        if (s.cwd !== null && s.cwd.trim() !== "") {
          metaParts.push(s.cwd);
        }
        if (metaParts.length > 0) {
          pickLabel.append(t("p", metaParts.join(" · "), { className: "sf-hint mono" }));
        }
        detail.append(pickLabel);
        const wasBox = buildWasSeatCallout(s, state, () => chosenId);
        if (wasBox !== null) detail.append(wasBox);
        row.append(radio, detail);
        listWrap.append(row);
      }
      body.append(listWrap);
    }

    if (disabledList.length > 0) {
      const disSec = h("div", "sr-disabled-sec");
      disSec.append(t("p", say("rebind.disabledHeading"), { className: "confirm-label" }));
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
                t(
                  "span",
                  say("rebind.wasBadge", { line: s.was_seat.line, seat: s.was_seat.seat }),
                  {
                    className: "badge-muted mono sr-was-badge",
                  },
                ),
              ]
            : []),
        );
        detail.append(topLine);
        if (s.session_name !== null && s.session_name !== "") {
          detail.append(t("p", quoted(s.session_name), { className: "sr-session-quoted mono" }));
        }
        const wasBox = buildWasSeatCallout(s, state, () => chosenId);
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

    nextBtn.addEventListener("click", () => {
      const picked = selectable.find((s) => s.session_id === chosenId);
      if (picked === undefined) return;
      const curObj = findSeatObject(state.line, state.seat);
      const expectInstance = typeof curObj?.["instance"] === "string" ? curObj["instance"] : null;
      renderConfirmStep({
        line: state.line,
        seat: state.seat,
        chosen: picked,
        sessions: state.sessions,
        more: state.more,
        expectInstance,
      });
    });

    const foot = h("div", "prop-foot");
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.textContent = say("rebind.cancel");
    cancelBtn.addEventListener("click", () => closeRebindSeatSheet());
    foot.append(cancelBtn, nextBtn);

    sheet.replaceChildren(
      buildHeader(
        say("rebind.eyebrow"),
        say("rebind.titleForSeat", { line: visible(state.line), seat: visible(state.seat) }),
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
      buildHeader(say("rebind.eyebrow"), say("rebind.titleForSeat", { line: targetLine, seat })),
      t("p", say("rebind.loadingSessions"), { className: "sf-note" }),
    );
    showOverlaySurface(sheet, backdrop);

    const [listRes, rulesRes] = await Promise.all([
      deps.ask("session.list", {}),
      deps.ask("rules.show", { line: targetLine }, targetLine).catch(() => null),
    ]);
    if (!open || mySeq !== openSeq) return;

    const rules =
      rulesRes?.ok && rulesRes.result?.rules && typeof rulesRes.result.rules === "object"
        ? /** @type {Record<string, unknown>} */ (rulesRes.result.rules)
        : targetLine === page.line && page.rules && typeof page.rules === "object"
          ? /** @type {Record<string, unknown>} */ (page.rules)
          : null;
    const guard = isProtectedRebindSeat(rules, seat);
    if (guard.protected && guard.reason !== null) {
      renderTerminalOnly(targetLine, seat, guard.reason);
      return;
    }

    if (!listRes?.ok) {
      if (listRes?.error?.code === "unknown_op" || listRes?.error?.code === "not_listed") {
        page.sessionListSupported = false;
        deps.draw();
        renderUnavailable(say("rebind.restartRequiredTitle"), say("rebind.restartRequiredBody"));
        return;
      }
      renderUnavailable(
        say("rebind.cannotListTitle"),
        String(listRes?.error?.message || listRes?.error?.code || say("rebind.cannotListBody")),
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
