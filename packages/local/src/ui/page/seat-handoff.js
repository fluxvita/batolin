// Operator session handoff brief, rollover helpers, and session-list normalization for
// Change session (`seat.brief`, `seat.handoff`, `seat.rebind`, `session.list`).
// Pure DOM construction only; 100% CSP safe.

import { iconEl } from "./icons.js";
import { quoteShellWord } from "./seat-form.js";
import { quoted, textElement } from "./text.js";

/** Hard UTF-8 byte ceiling enforced by `seat.handoff` (`BRIEF_MAX_BYTES` in `seat-handoff.ts`). */
export const HANDOFF_BRIEF_MAX_BYTES = 8 * 1024;
export const FRESH_START_CHOICE = "__fresh_start__";

const UTF8_ENCODER = new TextEncoder();
const SEAT_NAME_RE = /^[a-z0-9_-]{1,64}$/;
const INVISIBLE_OR_SPACE_RE = /(?:\u200C|\u200D|\uFE0E|\uFE0F|\s)/gu;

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
      return `Already the session of ${targetLine}:${targetSeat}.`;
    }
    if (heldLine !== "" && heldSeat !== "") {
      return `Already seat ${heldLine}:${heldSeat} — ask that session to leave its line first.`;
    }
    return "Already holding another seat — ask that session to leave its line first.";
  }
  if (session.why_not === "started_by_batolin") {
    return "Started by batolin for a declared seat — cannot be moved to another seat.";
  }
  if (session.why_not === "host_off") {
    return `Host ${session.host} is not enabled (run batolin account add --host ${session.host}).`;
  }
  return String(session.why_not ?? "Not selectable.");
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
      text: "The session batolin started stops once its current turn is idle. batolin only starts a declared session again after this new session closes or leaves.",
      ...(rawPrevName !== "" ? { quotedName: quoted(rawPrevName) } : {}),
    });
  } else if (knownOpenedByPerson) {
    items.push({
      text: `The previous session stays open and is no longer seat ${line}:${seat}.`,
      ...(rawPrevName !== "" ? { quotedName: quoted(rawPrevName) } : {}),
    });
  } else if (hasInstance) {
    items.push({
      text: "If batolin started the session that is there now, it stops once it is idle. If you opened it, it stays open and is no longer this seat.",
      ...(rawPrevName !== "" ? { quotedName: quoted(rawPrevName) } : {}),
    });
  } else if (isDeclaredLauncher) {
    items.push({
      text: `${line}:${seat} currently has no running session. While this session holds the seat, batolin will not start the declared session until this session closes or leaves.`,
    });
  } else {
    items.push({
      text: `${line}:${seat} currently has no active session; the chosen session takes it now.`,
    });
  }

  items.push({
    text: "The seat's queue, name, description, and rules stay unchanged.",
  });

  const unconfirmed = Number(seatObj?.["unconfirmed"] ?? 0);
  const unconfirmedTail =
    " It is not known whether that session read them, and they are not sent again.";
  items.push({
    text:
      unconfirmed > 0
        ? `Messages already handed to the previous session and not yet confirmed (${unconfirmed} currently unconfirmed) are marked unconfirmed.${unconfirmedTail}`
        : `Messages already handed to the previous session and not yet confirmed are marked unconfirmed.${unconfirmedTail}`,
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
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(new Date(ms));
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
  const onDay = day !== null ? ` on ${day}` : "";
  const canSelect = opts?.canSelect !== false;

  const whyClause =
    was.reason === "left"
      ? `it left${onDay}`
      : was.reason === "unregistered"
        ? `the seat was removed${onDay}`
        : was.reason === "rebound"
          ? `the seat was given to another session${onDay}`
          : `another session took the seat${onDay}`;

  if (was.held) {
    return {
      address: addr,
      summary: `Was ${addr}, and is no longer a seat (${whyClause}) — it gets no messages and can send none.`,
      action: {
        kind: "held",
        note: `Another session holds ${addr} now.`,
      },
    };
  }

  if (was.reason === "unregistered") {
    return {
      address: addr,
      summary: `Was ${addr}, and is no longer a seat (${whyClause}) — it gets no messages and can send none.`,
      action: {
        kind: "copy_join",
        joinText: `join ${addr}`,
        guidance: "The page cannot recreate seats of that kind. Tell that session:",
      },
    };
  }

  const waitingNote =
    was.waiting !== null && was.waiting > 0
      ? `; ${was.waiting} ${was.waiting === 1 ? "message waits" : "messages wait"} for it`
      : "";
  return {
    address: addr,
    summary: `Was ${addr}, and is no longer a seat (${whyClause}; no session holds ${addr} now${waitingNote}) — it gets no messages and can send none.`,
    action: canSelect
      ? {
          kind: "give_seat",
          line: was.line,
          seat: was.seat,
          label: `Give ${addr} to this session…`,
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
 * Exact UTF-8 byte count for `text`.
 * @param {string} text
 * @returns {number}
 */
export function utf8ByteLength(text) {
  return UTF8_ENCODER.encode(text).byteLength;
}

/**
 * @typedef {{
 *   generated_at: string,
 *   line: string,
 *   seat: string,
 *   expect_instance: string | null,
 *   identity: {
 *     title: string | null,
 *     title_by: "person" | "session" | null,
 *     about: string | null,
 *     about_by: "person" | "session" | null,
 *     declared: boolean,
 *     state: string,
 *   },
 *   previous_session: {
 *     instance: string | null,
 *     live: boolean,
 *     host: string | null,
 *     session_id: string | null,
 *     session_name: string | null,
 *     cwd: string | null,
 *   },
 *   routing: {
 *     star_hub: boolean,
 *   },
 *   queue: {
 *     undelivered: number,
 *     unconfirmed: number,
 *     failed: number,
 *     total_unfinished: number,
 *   },
 *   recentCount: number,
 *   actions: {
 *     protected_on_page: boolean,
 *     can_rebind: boolean,
 *     can_fresh_start: boolean,
 *     fresh_start_needs_stop: boolean,
 *     rebind_command: string,
 *     fresh_start_command: string | null,
 *   },
 *   brief: string,
 *   brief_truncated: boolean,
 * }} NormalizedSeatBrief
 */

/**
 * Normalizes a `seat.brief` RPC payload into a safe client record, or `null` when malformed.
 * @param {unknown} raw
 * @returns {NormalizedSeatBrief | null}
 */
export function normalizeSeatBrief(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const r = /** @type {Record<string, unknown>} */ (raw);
  const line = typeof r["line"] === "string" ? r["line"] : "";
  const seat = typeof r["seat"] === "string" ? r["seat"] : "";
  const brief = typeof r["brief"] === "string" ? r["brief"] : null;
  if (line === "" || seat === "" || brief === null) return null;

  const expectRaw = r["expect_instance"];
  const expect_instance = typeof expectRaw === "string" ? expectRaw : null;

  const idObj =
    r["identity"] !== null && typeof r["identity"] === "object"
      ? /** @type {Record<string, unknown>} */ (r["identity"])
      : {};
  const prevObj =
    r["previous_session"] !== null && typeof r["previous_session"] === "object"
      ? /** @type {Record<string, unknown>} */ (r["previous_session"])
      : {};
  const routeObj =
    r["routing"] !== null && typeof r["routing"] === "object"
      ? /** @type {Record<string, unknown>} */ (r["routing"])
      : {};
  const qObj =
    r["queue"] !== null && typeof r["queue"] === "object"
      ? /** @type {Record<string, unknown>} */ (r["queue"])
      : {};
  const actObj =
    r["actions"] !== null && typeof r["actions"] === "object"
      ? /** @type {Record<string, unknown>} */ (r["actions"])
      : {};
  const nonNegInt = (/** @type {unknown} */ v) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;

  const byOf = (/** @type {unknown} */ v) => (v === "person" || v === "session" ? v : null);

  return {
    generated_at: typeof r["generated_at"] === "string" ? r["generated_at"] : "",
    line,
    seat,
    expect_instance,
    identity: {
      title: typeof idObj["title"] === "string" ? idObj["title"] : null,
      title_by: byOf(idObj["title_by"]),
      about: typeof idObj["about"] === "string" ? idObj["about"] : null,
      about_by: byOf(idObj["about_by"]),
      declared: idObj["declared"] === true,
      state: typeof idObj["state"] === "string" ? idObj["state"] : "unknown",
    },
    previous_session: {
      instance: typeof prevObj["instance"] === "string" ? prevObj["instance"] : null,
      live: prevObj["live"] === true,
      host: typeof prevObj["host"] === "string" ? prevObj["host"] : null,
      session_id: typeof prevObj["session_id"] === "string" ? prevObj["session_id"] : null,
      session_name: typeof prevObj["session_name"] === "string" ? prevObj["session_name"] : null,
      cwd: typeof prevObj["cwd"] === "string" ? prevObj["cwd"] : null,
    },
    routing: {
      star_hub: routeObj["star_hub"] === true,
    },
    queue: {
      undelivered: nonNegInt(qObj["undelivered"]),
      unconfirmed: nonNegInt(qObj["unconfirmed"]),
      failed: nonNegInt(qObj["failed"]),
      total_unfinished: nonNegInt(qObj["total_unfinished"]),
    },
    recentCount: Array.isArray(r["recent"]) ? r["recent"].length : 0,
    actions: {
      protected_on_page: actObj["protected_on_page"] === true,
      can_rebind: actObj["can_rebind"] !== false,
      can_fresh_start: actObj["can_fresh_start"] === true,
      fresh_start_needs_stop: actObj["fresh_start_needs_stop"] === true,
      rebind_command: typeof actObj["rebind_command"] === "string" ? actObj["rebind_command"] : "",
      fresh_start_command:
        typeof actObj["fresh_start_command"] === "string" ? actObj["fresh_start_command"] : null,
    },
    brief,
    brief_truncated: r["brief_truncated"] === true,
  };
}

/**
 * Formats a concise counter summary of queued and recent items captured in `seat.brief`.
 * @param {NormalizedSeatBrief} seatBrief
 * @returns {string}
 */
export function summarizeSeatBriefCounts(seatBrief) {
  const q = seatBrief.queue.total_unfinished;
  const r = seatBrief.recentCount;
  const qPart = `${q} unfinished in queue`;
  const rPart = `${r} recent ${r === 1 ? "message" : "messages"}`;
  return `${qPart} · ${rPart}`;
}

/**
 * Validates the current operator handoff brief draft against `HANDOFF_BRIEF_MAX_BYTES`.
 * @param {string} briefText
 * @param {boolean} sendBrief
 * @returns {{
 *   ok: boolean,
 *   bytes: number,
 *   overLimit: boolean,
 *   emptyWhenSending: boolean,
 *   message: string | null,
 * }}
 */
export function validateHandoffBriefDraft(briefText, sendBrief) {
  const bytes = utf8ByteLength(briefText);
  if (!sendBrief) {
    return { ok: true, bytes, overLimit: false, emptyWhenSending: false, message: null };
  }
  if (briefText.replace(INVISIBLE_OR_SPACE_RE, "") === "") {
    return {
      ok: false,
      bytes,
      overLimit: false,
      emptyWhenSending: true,
      message: "Handoff brief cannot be empty while queue-on-switch is enabled.",
    };
  }
  if (bytes > HANDOFF_BRIEF_MAX_BYTES) {
    return {
      ok: false,
      bytes,
      overLimit: true,
      emptyWhenSending: false,
      message: `Handoff brief exceeds ${HANDOFF_BRIEF_MAX_BYTES} bytes (${bytes} bytes).`,
    };
  }
  return { ok: true, bytes, overLimit: false, emptyWhenSending: false, message: null };
}

/**
 * Builds the exact allowlisted `seat.handoff` request payload accepted by `handoffParams` in `ui/seats.ts`.
 * Never includes `session_id` on `fresh_start`, and never includes `brief` when `send_brief === false`
 * or when the operator left the generated brief unchanged.
 *
 * @param {{
 *   line: string,
 *   seat: string,
 *   mode: "rebind" | "fresh_start",
 *   expectInstance: string | null,
 *   sessionId?: string | null | undefined,
 *   sendBrief: boolean,
 *   briefText?: string | undefined,
 *   originalBrief?: string | undefined,
 * }} opts
 * @returns {Record<string, unknown>}
 */
export function buildHandoffParams(opts) {
  const send = opts.sendBrief !== false;
  /** @type {Record<string, unknown>} */
  const out = {
    line: opts.line,
    seat: opts.seat,
    mode: opts.mode,
    expect_instance: typeof opts.expectInstance === "string" ? opts.expectInstance : null,
    ...(opts.mode === "rebind" ? { session_id: String(opts.sessionId ?? "") } : {}),
    send_brief: send,
  };
  if (
    send &&
    typeof opts.briefText === "string" &&
    opts.briefText.trim() !== "" &&
    opts.briefText !== opts.originalBrief
  ) {
    out["brief"] = opts.briefText;
  }
  return out;
}

/**
 * Renders the zero-token Handoff Brief box (`Copy brief`, collapsible preview/editor, byte meter,
 * and optional queue-on-switch toggle).
 *
 * @param {{
 *   seatBrief: NormalizedSeatBrief,
 *   allowSendToggle: boolean,
 *   initialSendBrief?: boolean | undefined,
 *   initialBriefText?: string | undefined,
 *   initialExpanded?: boolean | undefined,
 *   copyText: (text: string, btn?: HTMLElement | null) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   onDraftChange?: (draft: { sendBrief: boolean, briefText: string, expanded: boolean, valid: boolean, userToggledSend?: boolean }) => void,
 * }} opts
 * @returns {{ el: HTMLElement, setSendBrief: (next: boolean) => void }}
 */
export function renderHandoffBriefSection(opts) {
  const { seatBrief } = opts;
  let sendBrief = opts.allowSendToggle ? opts.initialSendBrief === true : false;
  let briefText =
    typeof opts.initialBriefText === "string" ? opts.initialBriefText : seatBrief.brief;
  let expanded = opts.initialExpanded === true;

  const box = h("div", "sr-handoff-box");
  box.id = "sr-handoff-box";

  const head = h("div", "sr-handoff-head");
  const headLeft = h("div", "sr-handoff-title-group");
  headLeft.append(
    t("span", "Handoff brief", { className: "confirm-label" }),
    t("span", summarizeSeatBriefCounts(seatBrief), { className: "badge-muted mono" }),
    ...(seatBrief.brief_truncated
      ? [t("span", "truncated (8 KiB)", { className: "badge-muted mono sr-was-badge" })]
      : []),
  );

  const headActions = h("div", "sr-handoff-actions");
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.id = "sr-copy-brief-btn";
  copyBtn.className = "btn-subtle sm";
  copyBtn.append(iconEl(document, "copy", { size: 11 }), t("span", "Copy brief"));
  copyBtn.addEventListener("click", () => {
    const toCopy = briefText.trim() !== "" ? briefText : seatBrief.brief;
    opts.copyText(toCopy, copyBtn);
    opts.showReceipt("Copied handoff brief.");
  });

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.id = "sr-toggle-brief-btn";
  toggleBtn.className = "btn-subtle sm";
  toggleBtn.textContent = expanded ? "Hide brief" : "Preview & edit";
  toggleBtn.setAttribute("aria-expanded", String(expanded));

  headActions.append(copyBtn, toggleBtn);
  head.append(headLeft, headActions);
  box.append(head);

  /** @type {HTMLInputElement | null} */
  let sendCheckbox = null;
  if (opts.allowSendToggle) {
    const sendRow = /** @type {HTMLLabelElement} */ (document.createElement("label"));
    sendRow.className = "sr-handoff-send-row";
    sendRow.setAttribute("for", "sr-send-brief-chk");
    const chk = document.createElement("input");
    sendCheckbox = chk;
    chk.type = "checkbox";
    chk.id = "sr-send-brief-chk";
    chk.checked = sendBrief;
    const labelCol = h("div", "sr-handoff-send-copy");
    labelCol.append(
      t("span", "Queue handoff brief for the new session", { className: "sr-handoff-send-title" }),
      t(
        "span",
        "Queues this deterministic brief as a turn-end message after switching. Leave unchecked if you already pasted the copied brief into a desktop session.",
        { className: "sf-hint" },
      ),
    );
    sendRow.append(chk, labelCol);
    box.append(sendRow);

    chk.addEventListener("change", () => {
      sendBrief = chk.checked;
      syncValidation(true);
    });
  } else {
    box.append(
      t(
        "p",
        "Copy this deterministic brief to seed the new session before or after running the terminal command below.",
        { className: "sf-hint" },
      ),
    );
  }

  const editorWrap = h("div", "sr-brief-editor");
  editorWrap.id = "sr-brief-editor";
  editorWrap.hidden = !expanded;

  const textarea = document.createElement("textarea");
  textarea.id = "sr-brief-textarea";
  textarea.className = "sr-brief-textarea mono";
  textarea.rows = 7;
  textarea.setAttribute("aria-label", "Handoff brief text");
  textarea.value = briefText;

  const foot = h("div", "sr-brief-foot");
  const byteEl = t("span", "", { className: "sr-brief-bytes mono" });
  byteEl.id = "sr-brief-bytes";

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.id = "sr-reset-brief-btn";
  resetBtn.className = "btn-subtle sm";
  resetBtn.textContent = "Reset";
  resetBtn.hidden = briefText === seatBrief.brief;
  resetBtn.addEventListener("click", () => {
    briefText = seatBrief.brief;
    textarea.value = briefText;
    syncValidation();
  });

  foot.append(byteEl, resetBtn);

  const errEl = t("p", "", { className: "sf-field-err" });
  errEl.id = "sr-brief-error";
  errEl.setAttribute("role", "alert");
  errEl.hidden = true;

  editorWrap.append(textarea, foot, errEl);
  box.append(editorWrap);

  /** @param {boolean} [userToggledSend] */
  function syncValidation(userToggledSend = false) {
    const check = validateHandoffBriefDraft(briefText, sendBrief);
    byteEl.textContent = `${check.bytes} / ${HANDOFF_BRIEF_MAX_BYTES} bytes`;
    byteEl.classList.toggle("is-bad", !check.ok);
    resetBtn.hidden = briefText === seatBrief.brief;
    if (check.message !== null) {
      errEl.textContent = check.message;
      errEl.hidden = false;
    } else {
      errEl.textContent = "";
      errEl.hidden = true;
    }
    opts.onDraftChange?.({
      sendBrief,
      briefText,
      expanded,
      valid: check.ok,
      userToggledSend,
    });
  }

  textarea.addEventListener("input", () => {
    briefText = textarea.value;
    syncValidation();
  });

  toggleBtn.addEventListener("click", () => {
    expanded = !expanded;
    editorWrap.hidden = !expanded;
    toggleBtn.textContent = expanded ? "Hide brief" : "Preview & edit";
    toggleBtn.setAttribute("aria-expanded", String(expanded));
    opts.onDraftChange?.({
      sendBrief,
      briefText,
      expanded,
      valid: validateHandoffBriefDraft(briefText, sendBrief).ok,
    });
  });

  syncValidation();
  return {
    el: box,
    setSendBrief(next) {
      sendBrief = Boolean(next);
      if (sendCheckbox !== null) sendCheckbox.checked = sendBrief;
      syncValidation(false);
    },
  };
}
